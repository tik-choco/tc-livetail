use crate::attachments::{Rate, Store, Stored, Upload};
use anyhow::{ensure, Context, Result};
use livetail::{
    protocol::{Attachment, Record, MAX_PLAINTEXT},
    state::MAX_PEERS,
};
use serde::Serialize;
use std::{
    collections::{HashMap, VecDeque},
    fs::{self, File, OpenOptions},
    io::{self, Write},
    os::unix::fs::{FileExt, MetadataExt, OpenOptionsExt, PermissionsExt},
    path::{Path, PathBuf},
    time::{Duration, Instant},
};
use time::{format_description::well_known::Rfc3339, OffsetDateTime};

const MAX_TEXT_CHARS: usize = 4000;
const MAX_RECENT_IDS: usize = 128;
const MAX_REQUESTS: usize = 10;
const RATE_WINDOW: Duration = Duration::from_secs(60);

#[derive(Default)]
struct Browser {
    recent_ids: VecDeque<String>,
    attempts: VecDeque<Instant>,
    uploads: Rate,
}

pub struct Inbox {
    path: PathBuf,
    inputs: Vec<PathBuf>,
    browsers: HashMap<String, Browser>,
    pub store: Store,
}

#[derive(Serialize)]
struct Entry<'a> {
    id: &'a str,
    at: String,
    from: &'a str,
    text: &'a str,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    files: Vec<Stored>,
}

impl Inbox {
    pub fn new(
        path: PathBuf,
        inputs: &[PathBuf],
        attachments: Option<PathBuf>,
        max_bytes: u64,
    ) -> Result<Self> {
        // Compare names even when the inbox and an input have yet to be created.
        let resolved = resolve_parent(&path).context("Invalid inbox path")?;
        ensure!(
            !inputs
                .iter()
                .any(|input| resolve_parent(input).is_ok_and(|input| input == resolved)),
            "Inbox must be separate from all --file inputs"
        );
        open(&path, inputs).with_context(|| format!("Cannot open inbox {}", path.display()))?;
        let dir = attachments.unwrap_or_else(|| {
            let mut name = resolved.into_os_string();
            name.push(".files");
            name.into()
        });
        let store = Store::new(dir, max_bytes).context("Cannot open attachment store")?;
        Ok(Self {
            store,
            path,
            inputs: inputs.to_vec(),
            browsers: HashMap::new(),
        })
    }

    pub fn forget(&mut self, did: &str) {
        self.browsers.remove(did);
    }

    fn submit(
        &mut self,
        did: &str,
        id: &str,
        text: &str,
        files: Vec<Attachment>,
        at: Instant,
    ) -> bool {
        let text = text.trim();
        if !valid_id(id) || text.is_empty() || text.chars().nth(MAX_TEXT_CHARS).is_some() {
            return false;
        }
        let Ok(files) = self.store.resolve(files) else {
            return false;
        };
        let Some(browser) = browser(&mut self.browsers, did) else {
            return false;
        };
        if browser.recent_ids.iter().any(|saved| saved == id) {
            return true;
        }
        while browser
            .attempts
            .front()
            .is_some_and(|&sent| at.duration_since(sent) >= RATE_WINDOW)
        {
            browser.attempts.pop_front();
        }
        if browser.attempts.len() >= MAX_REQUESTS {
            return false;
        }
        browser.attempts.push_back(at);

        if append(&self.path, &self.inputs, did, id, text, files).is_err() {
            return false;
        }
        if browser.recent_ids.len() == MAX_RECENT_IDS {
            browser.recent_ids.pop_front();
        }
        browser.recent_ids.push_back(id.to_owned());
        true
    }
}

fn browser<'a>(browsers: &'a mut HashMap<String, Browser>, did: &str) -> Option<&'a mut Browser> {
    if !browsers.contains_key(did) {
        if browsers.len() >= MAX_PEERS {
            return None;
        }
        browsers.insert(did.to_owned(), Browser::default());
    }
    browsers.get_mut(did)
}

fn valid_id(id: &str) -> bool {
    (1..=64).contains(&id.len())
        && id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
}

pub fn transfer(
    inbox: Option<&mut Inbox>,
    did: &str,
    pending: &mut Option<Upload>,
    record: Record,
    at: Instant,
) -> Record {
    let target = inbox.and_then(|inbox| {
        let rate = &mut browser(&mut inbox.browsers, did)?.uploads;
        Some((&inbox.store, rate))
    });
    let (id, offset) = match record {
        Record::Upload { id, sha256, size } => {
            let flushed = pending.take().is_none_or(|upload| upload.flush().is_ok());
            let offset = target.and_then(|(store, rate)| {
                if !flushed || !valid_id(&id) {
                    return None;
                }
                *pending = store.start(&id, sha256, size, rate, at).ok()?;
                Some(pending.as_ref().map_or(size, |upload| upload.offset))
            });
            (id, offset)
        }
        Record::Chunk { id, offset, data } => {
            let next = target
                .and_then(|(store, rate)| store.chunk(pending, &id, offset, &data, rate, at).ok());
            if let Some(offset) = next.filter(|_| pending.is_some()) {
                return Record::ChunkAck { id, offset };
            }
            (id, next)
        }
        _ => unreachable!(),
    };
    Record::UploadState {
        id: if id.len() <= 64 { id } else { String::new() },
        ok: offset.is_some(),
        offset,
    }
}

pub fn respond(
    inbox: Option<&mut Inbox>,
    did: &str,
    id: String,
    text: &str,
    files: Vec<Attachment>,
    at: Instant,
) -> Record {
    let ok = inbox.is_some_and(|inbox| inbox.submit(did, &id, text, files, at));
    let result = Record::RequestResult { id, ok };
    // A malformed ID can consume nearly the entire incoming frame.
    if !ok && serde_json::to_vec(&result).is_ok_and(|bytes| bytes.len() > MAX_PLAINTEXT) {
        return Record::RequestResult {
            id: String::new(),
            ok,
        };
    }
    result
}

fn resolve_parent(path: &Path) -> Result<PathBuf> {
    let name = path.file_name().context("Expected a file name")?;
    let parent = path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    Ok(parent.canonicalize()?.join(name))
}

fn open(path: &Path, inputs: &[PathBuf]) -> Result<File> {
    match fs::symlink_metadata(path) {
        Ok(meta) => ensure!(meta.is_file(), "Inbox must be a regular file"),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(error.into()),
    }
    let file = OpenOptions::new()
        .read(true)
        .append(true)
        .create(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?;
    let meta = file.metadata()?;
    ensure!(meta.is_file(), "Inbox must be a regular file");
    // Check the open file by inode, including hard links and symlinked inputs.
    ensure!(
        !inputs.iter().any(|input| input
            .metadata()
            .is_ok_and(|input| { input.dev() == meta.dev() && input.ino() == meta.ino() })),
        "Inbox must be separate from all --file inputs"
    );
    if meta.mode() & 0o7777 != 0o600 {
        file.set_permissions(fs::Permissions::from_mode(0o600))?;
    }
    Ok(file)
}

fn append(
    path: &Path,
    inputs: &[PathBuf],
    did: &str,
    id: &str,
    text: &str,
    files: Vec<Stored>,
) -> Result<()> {
    let mut line = serde_json::to_vec(&Entry {
        id,
        at: OffsetDateTime::now_utc().format(&Rfc3339)?,
        from: did,
        text,
        files,
    })?;
    line.push(b'\n');

    let mut file = open(path, inputs)?;
    file.try_lock()?;
    let start = file.metadata()?.len();
    if start > 0 {
        let mut last = [0];
        file.read_exact_at(&mut last, start - 1)?;
        if last[0] != b'\n' {
            line.insert(0, b'\n');
        }
    }
    let written = file.write(&line)?;
    let result = if written == line.len() {
        file.sync_data()
    } else {
        Err(io::Error::new(
            io::ErrorKind::WriteZero,
            "Short inbox write",
        ))
    };
    if result.is_err() && file.metadata()?.len() == start + written as u64 {
        // Undo the failed append while holding the lock, so the ID can be retried.
        file.set_len(start)?;
        file.sync_data()?;
    }
    result?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};
    use std::os::unix::fs::symlink;

    const DID: &str = "did:key:zBrowser";

    #[test]
    fn transfers_then_appends_only_completed_attachments() {
        use sha2::{Digest, Sha256};
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("requests.jsonl");
        let sha256 = hex::encode(Sha256::digest(b"abc"));
        let mut inbox = Inbox::new(path.clone(), &[], None, 3).unwrap();
        let mut upload = None;
        let at = Instant::now();
        let file = || Attachment {
            sha256: sha256.clone(),
            name: "../dir\\foo\n.zip".into(),
            mime: "application/zip".into(),
            size: 3,
        };
        assert!(!inbox.submit(DID, "r", "text", vec![file()], at));
        let start = |id: &str| Record::Upload {
            id: id.into(),
            sha256: sha256.clone(),
            size: 3,
        };
        let chunk = |id: &str, offset, data: &str| Record::Chunk {
            id: id.into(),
            offset,
            data: data.into(),
        };
        let mut send = |record| {
            serde_json::to_value(transfer(Some(&mut inbox), DID, &mut upload, record, at)).unwrap()
        };
        assert_eq!(
            send(start("bad id")),
            json!({"t":"upload_state","id":"bad id","ok":false})
        );
        assert_eq!(
            send(start("a")),
            json!({"t":"upload_state","id":"a","ok":true,"offset":0})
        );
        assert_eq!(
            send(chunk("a", 0, "YQ")),
            json!({"t":"chunk_ack","id":"a","offset":1})
        );
        assert_eq!(
            send(start("b")),
            json!({"t":"upload_state","id":"b","ok":true,"offset":1})
        );
        assert_eq!(
            send(chunk("b", 1, "YmM")),
            json!({"t":"upload_state","id":"b","ok":true,"offset":3})
        );
        assert!(!inbox.submit(DID, "r", "text", vec![Attachment { size: 2, ..file() }], at));
        assert!(!inbox.submit(
            DID,
            "r",
            "text",
            vec![Attachment {
                mime: "x".repeat(129),
                ..file()
            }],
            at
        ));
        assert!(!inbox.submit(DID, "r", "text", (0..11).map(|_| file()).collect(), at));
        assert!(inbox.submit(DID, "r", "text", vec![file()], at));
        let entry: Value = serde_json::from_str(&fs::read_to_string(path).unwrap()).unwrap();
        let absolute = dir
            .path()
            .canonicalize()
            .unwrap()
            .join("requests.jsonl.files")
            .join(&sha256);
        assert_eq!(
            entry,
            json!({"id":"r","at":entry["at"],"from":DID,"text":"text","files":[
                {"name":"foo.zip","type":"application/zip","size":3,"sha256":sha256,"path":absolute}
            ]})
        );
    }

    #[test]
    fn appends_one_private_json_line_with_trimmed_text_and_utc_time() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("inbox.jsonl");
        let mut inbox = Inbox::new(path.clone(), &[], None, 1024).unwrap();
        let result = respond(
            Some(&mut inbox),
            DID,
            "r_1-A".into(),
            "\u{3000}Hello\n世界\t",
            vec![],
            Instant::now(),
        );
        assert_eq!(
            serde_json::to_value(result).unwrap(),
            json!({"t": "request_result", "id": "r_1-A", "ok": true})
        );
        let line = fs::read_to_string(&path).unwrap();
        assert!(line.ends_with('\n'));
        assert_eq!(line.lines().count(), 1);
        let entry: Value = serde_json::from_str(&line).unwrap();
        let at = entry["at"].as_str().unwrap();
        assert!(at.ends_with('Z'));
        assert!(OffsetDateTime::parse(at, &Rfc3339).is_ok());
        assert_eq!(
            entry,
            json!({"id": "r_1-A", "at": at, "from": DID, "text": "Hello\n世界"})
        );
        assert_eq!(path.metadata().unwrap().mode() & 0o7777, 0o600);
    }

    #[test]
    fn acknowledges_retries_without_appending_and_scopes_ids_by_browser() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("inbox.jsonl");
        let mut inbox = Inbox::new(path.clone(), &[], None, 1024).unwrap();
        let now = Instant::now();
        assert!(inbox.submit(DID, "same", "original", vec![], now));
        assert!(inbox.submit(DID, "same", "resend", vec![], now + RATE_WINDOW));
        assert!(inbox.submit(
            "did:key:zOther",
            "same",
            "separate browser",
            vec![],
            now + RATE_WINDOW
        ));
        let contents = fs::read_to_string(path).unwrap();
        assert_eq!(contents.lines().count(), 2);
        assert!(!contents.contains("resend"));
    }

    #[test]
    fn preserves_an_existing_last_line_without_a_newline() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("inbox.jsonl");
        fs::write(&path, "{\"id\":\"prior\"}").unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
        let mut inbox = Inbox::new(path.clone(), &[], None, 1024).unwrap();
        assert!(inbox.submit(DID, "next", "text", vec![], Instant::now()));
        let data = fs::read_to_string(&path).unwrap();
        let ids: Vec<Value> = data
            .lines()
            .map(|line| serde_json::from_str::<Value>(line).unwrap()["id"].clone())
            .collect();
        assert_eq!(ids, ["prior", "next"]);
        assert_eq!(path.metadata().unwrap().mode() & 0o7777, 0o600);
    }

    #[test]
    fn enforces_a_sliding_limit_without_counting_duplicates() {
        let dir = tempfile::tempdir().unwrap();
        let mut inbox = Inbox::new(dir.path().join("inbox.jsonl"), &[], None, 1024).unwrap();
        let now = Instant::now();
        for index in 0..10 {
            let at = now + Duration::from_secs(index);
            assert!(inbox.submit(DID, &index.to_string(), "new", vec![], at));
            assert!(inbox.submit(DID, "0", "duplicate", vec![], at));
        }
        assert!(!inbox.submit(DID, "10", "limited", vec![], now + Duration::from_secs(59)));
        assert!(inbox.submit(
            "did:key:zOther",
            "10",
            "separate limit",
            vec![],
            now + Duration::from_secs(59)
        ));
        assert!(inbox.submit(DID, "10", "new", vec![], now + RATE_WINDOW));
        assert!(!inbox.submit(DID, "11", "limited", vec![], now + RATE_WINDOW));
    }

    #[test]
    fn rejects_disabled_and_malformed_requests_and_accepts_4000_unicode_scalars() {
        let now = Instant::now();
        assert!(
            matches!(respond(None, DID, "disabled".into(), "text", vec![], now),
            Record::RequestResult { id, ok: false } if id == "disabled")
        );
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("inbox.jsonl");
        let mut inbox = Inbox::new(path.clone(), &[], None, 1024).unwrap();
        let valid_text = "😀".repeat(4000);
        for (id, text) in [
            ("", "text"),
            ("bad id", "text"),
            (&"a".repeat(65), "text"),
            ("blank", "\u{3000}\n"),
            ("oversize", &format!("{valid_text}😀")),
        ] {
            assert!(!inbox.submit(DID, id, text, vec![], now));
        }
        assert_eq!(path.metadata().unwrap().len(), 0);
        assert!(inbox.submit(DID, &"a".repeat(64), &valid_text, vec![], now));
    }

    #[test]
    fn oversized_invalid_id_still_gets_a_frame_sized_refusal() {
        let record = respond(
            None,
            DID,
            "x".repeat(MAX_PLAINTEXT - 35),
            "",
            vec![],
            Instant::now(),
        );
        assert!(matches!(record, Record::RequestResult { id, ok: false } if id.is_empty()));
    }

    #[test]
    fn refuses_symlinks_and_non_regular_files_and_can_retry_a_write_error() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("inbox.jsonl");
        let target = dir.path().join("target.jsonl");
        fs::write(&target, "untouched").unwrap();
        symlink(&target, &path).unwrap();
        assert!(Inbox::new(path.clone(), &[], None, 1024).is_err());
        assert!(Inbox::new(dir.path().to_owned(), &[], None, 1024).is_err());
        fs::remove_file(&path).unwrap();

        let mut inbox = Inbox::new(path.clone(), &[], None, 1024).unwrap();
        fs::remove_file(&path).unwrap();
        symlink(&target, &path).unwrap();
        let now = Instant::now();
        assert!(!inbox.submit(DID, "retry", "text", vec![], now));
        assert_eq!(fs::read_to_string(target).unwrap(), "untouched");
        fs::remove_file(&path).unwrap();
        assert!(inbox.submit(DID, "retry", "text", vec![], now));
        assert!(fs::read_to_string(path).unwrap().contains("retry"));
    }

    #[test]
    fn rejects_inputs_that_alias_the_inbox() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("inbox.jsonl");
        let alias = dir.path().join("alias.jsonl");
        assert!(Inbox::new(
            path.clone(),
            &[dir.path().join("./inbox.jsonl")],
            None,
            1024
        )
        .is_err());
        assert!(!path.exists());
        fs::write(&path, "original").unwrap();
        fs::hard_link(&path, &alias).unwrap();
        assert!(Inbox::new(path.clone(), std::slice::from_ref(&alias), None, 1024).is_err());
        fs::remove_file(&alias).unwrap();
        symlink(path, &alias).unwrap();
        assert!(Inbox::new(dir.path().join("inbox.jsonl"), &[alias], None, 1024).is_err());
    }
}

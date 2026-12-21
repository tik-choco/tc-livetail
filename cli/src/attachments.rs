use anyhow::{bail, ensure, Context, Result};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use livetail::protocol::{Attachment, AttachmentLimits};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    collections::VecDeque,
    fs::{self, DirBuilder, File, OpenOptions},
    io::{self, BufWriter, Write},
    os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

const MAX_CHUNK: usize = 11_264;
const RATE_BYTES: u64 = 256 * 1024 * 1024;
const RATE_WINDOW: Duration = Duration::from_secs(600);

// Coalesce charges for up to one second, expiring them at the last charge.
// This bounds accounting memory even for one-byte chunks.
#[derive(Default)]
pub struct Rate {
    buckets: VecDeque<(Instant, Instant, u64)>,
    used: u64,
}

impl Rate {
    fn charge(&mut self, at: Instant, bytes: u64) -> Result<()> {
        while self
            .buckets
            .front()
            .is_some_and(|&(_, last, _)| at.duration_since(last) >= RATE_WINDOW)
        {
            self.used -= self.buckets.pop_front().unwrap().2;
        }
        ensure!(bytes <= RATE_BYTES - self.used, "Upload rate exceeded");
        if let Some((_, last, total)) = self
            .buckets
            .back_mut()
            .filter(|(start, _, _)| at.duration_since(*start) < Duration::from_secs(1))
        {
            *last = at;
            *total += bytes;
        } else {
            self.buckets.push_back((at, at, bytes));
        }
        self.used += bytes;
        Ok(())
    }
}

pub struct Store {
    dir: PathBuf,
    pub limits: AttachmentLimits,
}

#[derive(Serialize)]
pub struct Stored {
    #[serde(flatten)]
    file: Attachment,
    path: PathBuf,
}

pub struct Upload {
    id: String,
    sha256: String,
    size: u64,
    pub offset: u64,
    hash: Sha256,
    writer: BufWriter<File>,
}

fn valid_hash(hash: &str) -> bool {
    hash.len() == 64
        && hash
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn basename(name: &str) -> String {
    let mut result = String::new();
    for c in name
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or_default()
        .chars()
        .filter(|c| !c.is_control())
    {
        if result.len() + c.len_utf8() > 255 {
            break;
        }
        result.push(c);
    }
    match result.trim() {
        "" | "." | ".." => "file".into(),
        name => name.into(),
    }
}

fn private_file(meta: &fs::Metadata) -> bool {
    meta.is_file() && meta.nlink() == 1 && meta.mode() & 0o7777 == 0o600
}

fn check_dir(dir: &Path) -> Result<()> {
    let meta = dir.symlink_metadata()?;
    ensure!(
        meta.is_dir() && meta.mode() & 0o7777 == 0o700,
        "Expected a private attachment directory (0700)"
    );
    Ok(())
}

impl Store {
    pub fn new(dir: PathBuf, max_bytes: u64) -> Result<Self> {
        // Remove trailing slashes before lstat so they cannot mask a symlink.
        let dir: PathBuf = dir.components().collect();
        match DirBuilder::new().mode(0o700).create(&dir) {
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
            result => result?,
        }
        check_dir(&dir)?;
        let dir = dir.canonicalize()?;
        ensure!(dir.to_str().is_some(), "Attachment path must be UTF-8");
        for entry in fs::read_dir(&dir)? {
            let entry = entry?;
            if !entry
                .file_name()
                .to_str()
                .and_then(|s| s.strip_prefix(".part-"))
                .is_some_and(valid_hash)
            {
                continue;
            }
            // Leave active uploads from another server alone.
            if let Ok(file) = OpenOptions::new()
                .read(true)
                .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
                .open(entry.path())
            {
                let meta = file.metadata()?;
                if meta.is_file()
                    && meta
                        .modified()?
                        .elapsed()
                        .is_ok_and(|age| age > Duration::from_secs(86400))
                    && file.try_lock().is_ok()
                {
                    fs::remove_file(entry.path())?;
                }
            }
        }
        Ok(Self {
            dir,
            limits: AttachmentLimits {
                max_bytes,
                max_files: 10,
            },
        })
    }

    fn completed(&self, hash: &str, size: u64) -> Result<bool> {
        ensure!(
            valid_hash(hash) && size <= self.limits.max_bytes,
            "Invalid attachment"
        );
        check_dir(&self.dir)?;
        match self.dir.join(hash).symlink_metadata() {
            Ok(meta) => {
                ensure!(
                    private_file(&meta) && meta.len() == size,
                    "Invalid stored file"
                );
                Ok(true)
            }
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(false),
            Err(e) => Err(e.into()),
        }
    }

    pub fn resolve(&self, files: Vec<Attachment>) -> Result<Vec<Stored>> {
        ensure!(files.len() <= self.limits.max_files, "Too many attachments");
        files
            .into_iter()
            .map(|mut file| {
                ensure!(
                    file.mime.chars().count() <= 128 && !file.mime.chars().any(char::is_control),
                    "Invalid media type"
                );
                ensure!(
                    self.completed(&file.sha256, file.size)?,
                    "Missing attachment"
                );
                file.name = basename(&file.name);
                Ok(Stored {
                    path: self.dir.join(&file.sha256),
                    file,
                })
            })
            .collect()
    }

    fn part(&self, hash: &str) -> PathBuf {
        self.dir.join(format!(".part-{hash}"))
    }

    pub fn start(
        &self,
        id: &str,
        sha256: String,
        size: u64,
        rate: &mut Rate,
        at: Instant,
    ) -> Result<Option<Upload>> {
        if self.completed(&sha256, size)? {
            return Ok(None);
        }
        // Charge for creating partials too, including abandoned and empty ones.
        rate.charge(at, 16 * 1024)?;
        let mut file = OpenOptions::new()
            .read(true)
            .append(true)
            .create(true)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(self.part(&sha256))?;
        file.try_lock()?;
        let meta = file.metadata()?;
        ensure!(
            private_file(&meta) && meta.len() <= size,
            "Invalid partial file"
        );
        let mut hash = Sha256::new();
        if meta.len() > 0 {
            rate.charge(at, meta.len().min(25 * 1024 * 1024))?;
            ensure!(
                io::copy(&mut file, &mut hash)? == meta.len(),
                "Partial changed"
            );
        }
        let upload = Upload {
            id: id.into(),
            sha256,
            size,
            offset: meta.len(),
            hash,
            writer: BufWriter::with_capacity(256 * 1024, file),
        };
        // Includes empty files and a crash between the last write and rename.
        if upload.offset == size {
            self.finish(upload)?;
            return Ok(None);
        }
        Ok(Some(upload))
    }

    pub fn chunk(
        &self,
        pending: &mut Option<Upload>,
        id: &str,
        offset: u64,
        data: &str,
        rate: &mut Rate,
        at: Instant,
    ) -> Result<u64> {
        let mut upload = pending.take().context("No upload")?;
        ensure!(
            upload.id == id && upload.offset == offset,
            "Unexpected chunk"
        );
        let bytes = URL_SAFE_NO_PAD.decode(data)?;
        let len = bytes.len() as u64;
        ensure!(
            (1..=MAX_CHUNK).contains(&bytes.len()) && len <= upload.size - offset,
            "Invalid chunk length"
        );
        rate.charge(at, len)?;
        upload.writer.write_all(&bytes)?;
        upload.hash.update(&bytes);
        upload.offset += len;
        if upload.offset == upload.size {
            self.finish(upload)?;
        } else {
            *pending = Some(upload);
        }
        Ok(offset + len)
    }

    fn finish(&self, mut upload: Upload) -> Result<()> {
        check_dir(&self.dir)?;
        let part = self.part(&upload.sha256);
        if hex::encode(upload.hash.finalize()) != upload.sha256 {
            fs::remove_file(part)?;
            // Discard the buffered suffix without writing it on drop.
            drop(upload.writer.into_parts());
            bail!("Hash mismatch");
        }
        upload.writer.flush()?;
        let file = upload.writer.get_ref();
        let meta = file.metadata()?;
        let current = part.symlink_metadata()?;
        ensure!(
            private_file(&current)
                && meta.len() == upload.size
                && current.dev() == meta.dev()
                && current.ino() == meta.ino(),
            "Partial changed"
        );
        file.sync_all()?;
        fs::rename(part, self.dir.join(upload.sha256))?;
        File::open(&self.dir)?.sync_all()?;
        Ok(())
    }
}

impl Upload {
    pub fn flush(mut self) -> Result<()> {
        self.writer.flush()?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{os::unix::fs::symlink, time::SystemTime};

    fn hash(data: &[u8]) -> String {
        hex::encode(Sha256::digest(data))
    }

    #[test]
    fn resumes_a_buffered_partial_after_disconnect_and_deduplicates() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path().join("files");
        let store = Store::new(dir.clone(), 6).unwrap();
        assert_eq!(dir.metadata().unwrap().mode() & 0o777, 0o700);
        let digest = hash(b"abcdef");
        let part = store.part(&digest);
        let path = dir.join(&digest);
        let at = Instant::now();
        let rate = &mut Rate::default();
        let mut upload = store.start("a", digest.clone(), 6, rate, at).unwrap();
        assert_eq!(
            store.chunk(&mut upload, "a", 0, "YWJj", rate, at).unwrap(),
            3
        );
        assert_eq!(part.metadata().unwrap().len(), 0);
        assert!(store.start("busy", digest.clone(), 6, rate, at).is_err());
        drop(upload);
        assert_eq!(fs::read(&part).unwrap(), b"abc");
        let mut upload = store.start("b", digest.clone(), 6, rate, at).unwrap();
        assert_eq!(upload.as_ref().unwrap().offset, 3);
        assert_eq!(
            store.chunk(&mut upload, "b", 3, "ZGVm", rate, at).unwrap(),
            6
        );
        assert!(upload.is_none() && !part.exists());
        assert_eq!(fs::read(&path).unwrap(), b"abcdef");
        let meta = path.metadata().unwrap();
        assert!(private_file(&meta));
        let used = rate.used;
        assert!(store
            .start("c", digest.clone(), 6, rate, at)
            .unwrap()
            .is_none());
        assert_eq!(used, rate.used);
        assert_eq!(path.metadata().unwrap().ino(), meta.ino());
        assert!(!part.exists());
        assert!(store.start("d", digest, 5, rate, at).is_err());
        assert!(store
            .start("empty", hash(b""), 0, rate, at)
            .unwrap()
            .is_none());
        assert!(dir.join(hash(b"")).is_file());
    }

    #[test]
    fn refuses_invalid_starts_offsets_and_chunks_and_discards_bad_hashes() {
        let temp = tempfile::tempdir().unwrap();
        let store = Store::new(temp.path().join("files"), 20000).unwrap();
        let digest = hash(b"abc");
        let at = Instant::now();
        let rate = &mut Rate::default();
        for (sha, size) in [
            (digest.clone(), 20001),
            (digest.to_uppercase(), 3),
            ("../bad".into(), 3),
        ] {
            assert!(store.start("a", sha, size, rate, at).is_err());
        }
        assert!(!store.part(&digest).exists());
        for (id, offset, data) in [
            ("b", 0, "YQ".into()),
            ("a", 1, "YQ".into()),
            ("a", 0, "!!".into()),
            ("a", 0, URL_SAFE_NO_PAD.encode([0; MAX_CHUNK + 1])),
        ] {
            let mut upload = store.start("a", digest.clone(), 20000, rate, at).unwrap();
            assert!(store
                .chunk(&mut upload, id, offset, &data, rate, at)
                .is_err());
            assert!(upload.is_none());
            assert_eq!(store.part(&digest).metadata().unwrap().len(), 0);
        }
        let mut upload = store.start("a", digest.clone(), 3, rate, at).unwrap();
        assert!(store.chunk(&mut upload, "a", 0, "ZGVm", rate, at).is_err());
        assert!(!store.part(&digest).exists() && !store.dir.join(&digest).exists());
    }

    #[test]
    fn rejects_symlinks_and_cleans_only_stale_partials() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path().join("files");
        let store = Store::new(dir.clone(), 100).unwrap();
        let alias = temp.path().join("alias");
        symlink(&dir, &alias).unwrap();
        assert!(Store::new(alias.join(""), 100).is_err());
        assert!(Store::new(alias, 100).is_err());
        let old = store.part(&hash(b"old"));
        let new = store.part(&hash(b"new"));
        File::create(&old)
            .unwrap()
            .set_modified(SystemTime::now() - Duration::from_secs(86401))
            .unwrap();
        File::create(&new).unwrap();
        let digest = hash(b"abc");
        let part = store.part(&digest);
        symlink(&new, &part).unwrap();
        let store = Store::new(dir.clone(), 100).unwrap();
        assert!(!old.exists() && new.exists() && part.is_symlink());
        let rate = &mut Rate::default();
        assert!(store
            .start("a", digest.clone(), 3, rate, Instant::now())
            .is_err());
        symlink(&new, dir.join(&digest)).unwrap();
        assert!(store.start("a", digest, 0, rate, Instant::now()).is_err());
    }

    #[test]
    fn sanitizes_basename_at_utf8_boundaries() {
        assert_eq!(basename("a/b\\c\n\u{0080}.zip"), "c.zip");
        assert_eq!(basename(".."), "file");
        assert_eq!(
            basename(&format!("a{}", "猫".repeat(90))),
            format!("a{}", "猫".repeat(84))
        );
    }

    #[test]
    fn limits_bytes_over_a_rolling_window() {
        let mut rate = Rate::default();
        let now = Instant::now();
        rate.charge(now, RATE_BYTES - 10).unwrap();
        rate.charge(now + Duration::from_secs(1), 10).unwrap();
        assert!(rate.charge(now + Duration::from_secs(599), 1).is_err());
        rate.charge(now + RATE_WINDOW, RATE_BYTES - 10).unwrap();
        assert!(rate.charge(now + RATE_WINDOW, 1).is_err());
    }
}

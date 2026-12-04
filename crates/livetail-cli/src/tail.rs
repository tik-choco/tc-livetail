use crate::{
    protocol::{encode, random, Event, Record},
    state::now,
};
use anyhow::{ensure, Result};
use serde_json::Value;
use std::{
    collections::{HashSet, VecDeque},
    fs::{File, Metadata, OpenOptions},
    io::{self, Read, Seek, SeekFrom},
    os::unix::fs::{FileExt, MetadataExt, OpenOptionsExt},
    path::PathBuf,
    time::UNIX_EPOCH,
};
use time::{format_description::well_known::Rfc3339, OffsetDateTime};

const MAX_LINE: usize = 262_144;
const MAX_EVENT: usize = 8_192;
const HISTORY_BYTES: usize = 32 * 1024 * 1024;

pub struct Filter {
    pub fields: Option<HashSet<String>>,
    pub string_chars: usize,
    pub timestamp_field: String,
}

impl Filter {
    fn event(&self, line: &[u8], fallback: u64) -> Option<Event> {
        let mut data: Value = serde_json::from_slice(line).ok()?;
        let object = data.as_object_mut()?;
        let at = object
            .get(&self.timestamp_field)
            .and_then(timestamp)
            .unwrap_or(fallback);
        if let Some(fields) = &self.fields {
            object.retain(|key, _| fields.contains(key));
        }
        self.truncate(&mut data);
        let event = Event { at, data };
        (serde_json::to_vec(&event).ok()?.len() <= MAX_EVENT).then_some(event)
    }

    fn truncate(&self, value: &mut Value) {
        match value {
            Value::String(text) => {
                if let Some((end, _)) = text.char_indices().nth(self.string_chars) {
                    text.truncate(end);
                }
            }
            Value::Array(items) => items.iter_mut().for_each(|value| self.truncate(value)),
            Value::Object(object) => object.values_mut().for_each(|value| self.truncate(value)),
            _ => {}
        }
    }
}

fn timestamp(value: &Value) -> Option<u64> {
    if let Some(number) = value.as_u64() {
        return if number < 100_000_000_000 {
            number.checked_mul(1_000)
        } else {
            (number <= 8_640_000_000_000_000).then_some(number)
        };
    }
    let dt = OffsetDateTime::parse(value.as_str()?, &Rfc3339).ok()?;
    (dt.unix_timestamp_nanos() / 1_000_000).try_into().ok()
}

pub struct Tail {
    path: PathBuf,
    source: Option<Source>,
    filter: Filter,
    initial: bool,
    initial_cutoff: Option<u64>,
}

struct Source {
    file: File,
    meta: Metadata,
    offset: u64,
    anchor: Vec<u8>,
    line: Vec<u8>,
    skip_line: bool,
}

impl Source {
    fn open(path: &PathBuf) -> io::Result<Self> {
        let file = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NONBLOCK)
            .open(path)?;
        let meta = file.metadata()?;
        if !meta.is_file() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Log must be a regular file",
            ));
        }
        Ok(Self {
            file,
            meta,
            offset: 0,
            anchor: Vec::new(),
            line: Vec::new(),
            skip_line: false,
        })
    }

    fn same_file(&self, other: &Metadata) -> bool {
        self.meta.dev() == other.dev() && self.meta.ino() == other.ino()
    }

    fn reset_if_truncated(&mut self) -> io::Result<()> {
        let mut current = vec![0; self.anchor.len()];
        let anchor_matches = self.file.metadata()?.len() >= self.offset
            && match self
                .file
                .read_exact_at(&mut current, self.offset - self.anchor.len() as u64)
            {
                Ok(()) => current == self.anchor,
                Err(err) if err.kind() == io::ErrorKind::UnexpectedEof => false,
                Err(err) => return Err(err),
            };
        if !anchor_matches {
            self.file.seek(SeekFrom::Start(0))?;
            self.offset = 0;
            self.anchor.clear();
            self.line.clear();
            self.skip_line = false;
        }
        Ok(())
    }

    fn consume(&mut self, bytes: &[u8], mut line: impl FnMut(&[u8])) {
        self.offset += bytes.len() as u64;
        if bytes.len() >= 128 {
            self.anchor.clear();
            self.anchor.extend_from_slice(&bytes[bytes.len() - 128..]);
        } else {
            let discard = (self.anchor.len() + bytes.len()).saturating_sub(128);
            self.anchor.drain(..discard);
            self.anchor.extend_from_slice(bytes);
        }
        for segment in bytes.split_inclusive(|b| *b == b'\n') {
            let ends = segment.ends_with(b"\n");
            if !self.skip_line && self.line.len() + segment.len() <= MAX_LINE {
                self.line.extend_from_slice(segment);
                if ends {
                    line(&self.line);
                }
            } else {
                self.skip_line = true;
                self.line.clear();
            }
            if ends {
                self.skip_line = false;
                self.line.clear();
            }
        }
    }
}

impl Tail {
    pub fn new(path: PathBuf, filter: Filter, history_hours: u64) -> Result<Self> {
        if let Ok(meta) = path.metadata() {
            ensure!(meta.is_file(), "Log must be a regular file");
        }
        Ok(Self {
            path,
            source: None,
            filter,
            initial: true,
            initial_cutoff: (history_hours != 0)
                .then(|| now().saturating_sub(history_hours * 3600) * 1000),
        })
    }

    pub fn poll(&mut self, mut push: impl FnMut(Event)) -> io::Result<()> {
        if self.source.is_none() {
            self.source = match Source::open(&self.path) {
                Ok(source) => Some(source),
                Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(()),
                Err(err) => return Err(err),
            };
        }
        let source = self.source.as_mut().unwrap();
        source.reset_if_truncated()?;
        let initial = self.initial;
        let cutoff = self.initial_cutoff;
        let mut push = |event: Event| {
            if !initial || cutoff.is_some_and(|cutoff| event.at >= cutoff) {
                push(event)
            }
        };
        let fallback = if self.initial {
            source
                .meta
                .modified()
                .ok()
                .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                .map_or(now() * 1_000, |time| time.as_millis() as u64)
        } else {
            now() * 1_000
        };
        let mut buffer = [0; 32_768];
        for _ in 0..8 {
            let count = source.file.read(&mut buffer)?;
            if count == 0 {
                self.initial = false;
                if self
                    .path
                    .metadata()
                    .is_ok_and(|meta| !source.same_file(&meta))
                {
                    // Read the old inode to EOF before switching to the replacement.
                    self.source = match Source::open(&self.path) {
                        Ok(next) => {
                            if !source.skip_line {
                                if let Some(event) = self.filter.event(&source.line, fallback) {
                                    push(event);
                                }
                            }
                            Some(next)
                        }
                        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(()),
                        Err(err) => return Err(err),
                    };
                }
                break;
            }
            source.consume(&buffer[..count], |line| {
                if let Some(event) = self.filter.event(line, fallback) {
                    push(event);
                }
            });
        }
        Ok(())
    }
}

pub struct History {
    pub stream: String,
    head: u64,
    entries: VecDeque<(Event, usize)>,
    bytes: usize,
    limit: usize,
    newest_evicted: Option<u64>,
}

impl History {
    pub fn new(limit: usize) -> Self {
        Self {
            stream: encode(random::<16>()),
            head: 0,
            entries: VecDeque::new(),
            bytes: 0,
            limit,
            newest_evicted: None,
        }
    }

    pub fn push(&mut self, event: Event) {
        let size = serde_json::to_vec(&event).expect("JSON event").len() + 1;
        self.head += 1;
        self.bytes += size;
        self.entries.push_back((event, size));
        while self.entries.len() > self.limit || self.bytes > HISTORY_BYTES {
            let (event, size) = self.entries.pop_front().unwrap();
            self.bytes -= size;
            self.newest_evicted = self.newest_evicted.max(Some(event.at));
        }
    }

    pub fn oldest_cursor(&self) -> u64 {
        self.head - self.entries.len() as u64
    }

    pub fn start(&self, stream: Option<&str>, cursor: Option<u64>, cutoff: u64) -> (u64, bool) {
        let skip = self
            .entries
            .iter()
            .take_while(|(event, _)| event.at < cutoff)
            .count() as u64;
        let start = self.oldest_cursor() + skip;
        if stream == Some(self.stream.as_str()) {
            if let Some(cursor) = cursor.filter(|n| (self.oldest_cursor()..=self.head).contains(n))
            {
                return (cursor.max(start), false);
            }
        }
        (
            start,
            stream.is_some()
                || cursor.is_some()
                || self.newest_evicted.is_some_and(|at| at >= cutoff),
        )
    }

    pub fn head(&self) -> u64 {
        self.head
    }

    pub fn batch(&self, after: u64, cutoff: Option<(u64, u64)>) -> Option<Record> {
        let offset = after.checked_sub(self.oldest_cursor())?;
        if after >= self.head {
            return None;
        }
        let mut cursor = after;
        let mut size = 0;
        let mut events = Vec::new();
        for (event, bytes) in self.entries.iter().skip(offset as usize).take(64) {
            if cutoff.is_none_or(|(at, through)| cursor >= through || event.at >= at) {
                if size + bytes > 15_000 {
                    break;
                }
                size += bytes;
                events.push(event.clone());
            }
            cursor += 1;
        }
        Some(Record::Events { cursor, events })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::io::Write;

    #[test]
    fn applies_time_window_on_initial_connection_and_resume() {
        let mut history = History::new(8);
        for at in [1, 2, 5, 3, 6, 4, 7] {
            history.push(Event {
                at,
                data: json!({}),
            });
        }
        for (stream, resume, start, expected) in [
            (None, None, 2, &[5, 6, 7][..]),
            (Some(history.stream.as_str()), Some(1), 2, &[5, 6, 7]),
            (Some(history.stream.as_str()), Some(3), 3, &[6, 7]),
        ] {
            assert_eq!(history.start(stream, resume, 5), (start, false));
            let Record::Events { cursor, events } =
                history.batch(start, Some((5, history.head()))).unwrap()
            else {
                panic!()
            };
            assert_eq!(cursor, history.head());
            assert_eq!(
                events.iter().map(|event| event.at).collect::<Vec<_>>(),
                expected
            );
        }
    }

    #[test]
    fn reports_gaps_when_retained_history_cannot_resume() {
        let mut history = History::new(3);
        for at in 1..=4 {
            history.push(Event {
                at,
                data: json!({}),
            });
        }
        assert_eq!(
            history.start(Some(&history.stream), Some(2), 500),
            (4, false)
        );
        assert_eq!(history.start(Some(&history.stream), Some(0), 3), (2, true));
        assert_eq!(history.start(None, None, 2), (1, false));
        assert_eq!(history.start(None, None, 1), (1, true));
    }

    #[test]
    fn reads_partial_lines_and_rotated_files_with_filtering() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("events.jsonl");
        let mut file = File::create(&path).unwrap();
        write!(file, "{{\"type\":\"started\",\"text\":\"é日").unwrap();
        let mut tail = Tail::new(
            path.clone(),
            Filter {
                fields: Some(["type".into(), "text".into()].into()),
                string_chars: 1,
                timestamp_field: "timestamp".into(),
            },
            6,
        )
        .unwrap();
        let mut events = Vec::new();
        tail.poll(|event| events.push(event.data)).unwrap();
        assert!(events.is_empty());
        writeln!(file, "\",\"extra\":123}}").unwrap();
        std::fs::rename(&path, dir.path().join("old")).unwrap();
        std::fs::write(&path, "{\"type\":\"finished\"}\n").unwrap();
        tail.poll(|event| events.push(event.data)).unwrap();
        tail.poll(|event| events.push(event.data)).unwrap();
        assert_eq!(
            events,
            [json!({"type":"s", "text":"é"}), json!({"type":"f"})]
        );
        std::fs::write(&path, "{\"type\":\"queued\",\"extra\":42}\n").unwrap();
        tail.poll(|event| events.push(event.data)).unwrap();
        assert_eq!(events.last().unwrap(), &json!({"type":"q"}));
    }
}

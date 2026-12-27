use crate::{
    protocol::{encode, random, Defer, Event, HistoryRequest, Record, MAX_PLAINTEXT},
    state::now,
};
use anyhow::{ensure, Context, Result};
use serde_json::Value;
use std::{
    cmp::Reverse,
    collections::{BTreeMap, HashSet, VecDeque},
    fs::{File, Metadata, OpenOptions},
    io::{self, Read, Seek, SeekFrom},
    os::unix::fs::{FileExt, MetadataExt, OpenOptionsExt},
    path::PathBuf,
    time::UNIX_EPOCH,
};
use time::{format_description::well_known::Rfc3339, OffsetDateTime};

const MAX_LINE: usize = 262_144;
// The largest record envelope is share history with 22-byte stream/session IDs,
// a 16-digit request sequence and two 20-digit u64 cursors. Even at full
// plaintext size, the encoded private and signed share packets fit MAX_WIRE.
const MAX_EVENT: usize = MAX_PLAINTEXT - 179;
const BATCH_BYTES: usize = 15_000;
const BATCH_EVENTS: usize = 64;
const ELLIPSIS: char = '…';
const HISTORY_BYTES: usize = 32 * 1024 * 1024;

#[derive(Clone)]
pub struct Filter {
    pub fields: Option<HashSet<String>>,
    pub string_chars: usize,
    pub timestamp_field: String,
}

impl Filter {
    fn event(&self, line: &[u8], fallback: u64, source: Option<&str>) -> Option<Event> {
        let mut data: Value = serde_json::from_slice(line).ok()?;
        let object = data.as_object_mut()?;
        let at = object
            .get(&self.timestamp_field)
            .and_then(timestamp)
            .unwrap_or(fallback);
        let source_field = if object.contains_key("file") {
            "_file"
        } else {
            "file"
        };
        if let Some(fields) = &self.fields {
            object.retain(|key, _| fields.contains(key));
        }
        visit_strings(&mut data, &mut |text| {
            if let Some((end, _)) = text.char_indices().nth(self.string_chars) {
                if let Some((last, _)) = text[..end].char_indices().next_back() {
                    text.truncate(last);
                    text.push(ELLIPSIS);
                } else {
                    text.clear();
                }
            }
        });
        if let Some(source) = source {
            data[source_field] = Value::String(source.into());
        }
        let mut event = Event { at, data };
        let mut excess = serde_json::to_vec(&event)
            .ok()?
            .len()
            .saturating_sub(MAX_EVENT);
        if excess == 0 {
            return Some(event);
        }

        let marker_bytes = ELLIPSIS.len_utf8();
        let mut strings = Vec::new();
        visit_strings(&mut event.data, &mut |text| {
            let bytes: usize = text.chars().map(json_char_bytes).sum();
            if bytes > marker_bytes {
                strings.push((bytes, text));
            }
        });
        strings.sort_unstable_by_key(|(bytes, _)| Reverse(*bytes));
        for (bytes, text) in strings {
            let target = (excess + marker_bytes).min(bytes);
            let mut removed = 0;
            for (end, ch) in text.char_indices().rev() {
                removed += json_char_bytes(ch);
                if removed >= target {
                    text.truncate(end);
                    break;
                }
            }
            text.push(ELLIPSIS);
            excess = excess.saturating_sub(removed - marker_bytes);
            if excess == 0 {
                return Some(event);
            }
        }
        None
    }
}

fn visit_strings<'a>(value: &'a mut Value, visit: &mut impl FnMut(&'a mut String)) {
    match value {
        Value::String(text) => visit(text),
        Value::Array(items) => items
            .iter_mut()
            .for_each(|value| visit_strings(value, visit)),
        Value::Object(object) => object
            .values_mut()
            .for_each(|value| visit_strings(value, visit)),
        _ => {}
    }
}

// Measure the UTF-8 bytes serde_json emits inside a string's quotes.
fn json_char_bytes(ch: char) -> usize {
    match ch {
        '"' | '\\' | '\x08' | '\t' | '\n' | '\x0c' | '\r' => 2,
        '\x00'..='\x1f' => 6,
        _ => ch.len_utf8(),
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
    source_name: Option<String>,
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
            source_name: None,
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
        let snapshot = (initial && self.source_name.is_some()).then_some(source.meta.len());
        for _ in 0..8 {
            let limit = snapshot.map_or(buffer.len(), |end| {
                end.saturating_sub(source.offset).min(buffer.len() as u64) as usize
            });
            if limit == 0 {
                self.initial = false;
                break;
            }
            let count = source.file.read(&mut buffer[..limit])?;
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
                                if let Some(event) = self.filter.event(
                                    &source.line,
                                    fallback,
                                    self.source_name.as_deref(),
                                ) {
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
                if let Some(event) = self
                    .filter
                    .event(line, fallback, self.source_name.as_deref())
                {
                    push(event);
                }
            });
        }
        Ok(())
    }
}

pub struct Tails {
    inputs: Vec<(Tail, Option<String>)>,
}

impl Tails {
    pub fn new(paths: Vec<PathBuf>, filter: Filter, history_hours: u64) -> Result<Self> {
        let multiple = paths.len() > 1;
        let mut inputs = Vec::with_capacity(paths.len());
        for path in paths {
            let mut tail = Tail::new(path, filter.clone(), history_hours)?;
            if multiple {
                tail.source_name = Some(
                    tail.path
                        .file_stem()
                        .context("Log path needs a file name")?
                        .to_string_lossy()
                        .into_owned(),
                );
            }
            inputs.push((tail, None));
        }
        Ok(Self { inputs })
    }

    pub fn replay(&mut self, history: &mut History) {
        if self.inputs.len() < 2 {
            return;
        }
        let mut ordered = BTreeMap::new();
        let mut bytes = 0;
        let mut discarded_through = None;
        // Read each initial snapshot before exposing cursor positions.
        while self.inputs.iter().any(|(tail, _)| tail.initial) {
            for (index, (tail, previous_error)) in self.inputs.iter_mut().enumerate() {
                if !tail.initial {
                    continue;
                }
                let mut order = tail.source.as_ref().map_or(0, |source| source.offset);
                let result = tail.poll(|event| {
                    history.head += 1;
                    let key = (event.at, index, order);
                    order += 1;
                    if discarded_through.is_some_and(|oldest| key <= oldest) {
                        return;
                    }
                    let size = event_size(&event);
                    bytes += size;
                    ordered.insert(key, (event, size));
                    while ordered.len() > history.limit || bytes > HISTORY_BYTES {
                        let (key, (evicted, size)) = ordered.pop_first().unwrap();
                        discarded_through = Some(key);
                        bytes -= size;
                        history.newest_evicted = history.newest_evicted.max(Some(evicted.at));
                    }
                });
                if result.is_err() || tail.source.is_none() {
                    tail.initial = false;
                }
                report_error(tail, previous_error, result);
            }
        }
        history.bytes = bytes;
        history.entries = ordered.into_values().collect();
    }

    pub fn poll(&mut self, history: &mut History) {
        let mut events = Vec::new();
        let multiple = self.inputs.len() > 1;
        for (tail, previous_error) in &mut self.inputs {
            let result = tail.poll(|event| {
                if multiple {
                    events.push(event);
                } else {
                    history.push(event);
                }
            });
            report_error(tail, previous_error, result);
        }
        events.sort_by_key(|event| event.at);
        for event in events {
            history.push(event);
        }
    }
}

fn report_error(tail: &Tail, previous: &mut Option<String>, result: io::Result<()>) {
    let error = result.err().map(|error| error.to_string());
    if let Some(error) = error.as_ref().filter(|_| error != *previous) {
        eprintln!("Log read error ({}): {error}", tail.path.display());
    }
    *previous = error;
}

fn event_size(event: &Event) -> usize {
    serde_json::to_vec(event).expect("JSON event").len() + 1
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
        let size = event_size(&event);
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

    pub fn recent_cursor(&self, positions: usize, max_bytes: usize) -> u64 {
        let mut bytes = 0;
        let count = self
            .entries
            .iter()
            .rev()
            .take(positions)
            .take_while(|(_, size)| {
                bytes += size;
                bytes <= max_bytes
            })
            .count();
        self.head - count as u64
    }

    pub fn head(&self) -> u64 {
        self.head
    }

    pub fn batch(&self, after: u64, cutoff: Option<(u64, u64)>) -> Option<Record> {
        self.replay_batch(after, cutoff, None)
    }

    pub fn replay_batch(
        &self,
        after: u64,
        cutoff: Option<(u64, u64)>,
        defer: Option<&Defer>,
    ) -> Option<Record> {
        let offset = after.checked_sub(self.oldest_cursor())? as usize;
        if after >= self.head {
            return None;
        }
        let mut cursor = after;
        let mut size = 0;
        let mut events = Vec::new();
        let replay = cutoff.filter(|(_, through)| after < *through);
        let positions = replay.map_or(BATCH_EVENTS, |(_, through)| {
            let positions = (through - after) as usize;
            if defer.is_some() {
                positions
            } else {
                positions.min(BATCH_EVENTS)
            }
        });
        let end = (offset + positions).min(self.entries.len());
        for (event, bytes) in self.entries.range(offset..end) {
            if replay.is_none_or(|(at, _)| {
                event.at >= at && defer.is_none_or(|filter| !filter.matches(event))
            }) {
                // A single filtered event can exceed the batch budget and still fit a frame.
                if events.len() == BATCH_EVENTS
                    || (size + bytes > BATCH_BYTES && !events.is_empty())
                {
                    break;
                }
                size += bytes;
                events.push(event.clone());
            }
            cursor += 1;
        }
        Some(Record::Events { cursor, events })
    }

    pub fn page(&self, request: HistoryRequest, defer: &Defer, from: u64, cutoff: u64) -> Record {
        let oldest = self.oldest_cursor();
        let start = from.saturating_sub(oldest) as usize;
        let end = request.before.saturating_sub(oldest) as usize;
        let gap = request.before > from
            && oldest > from
            && self.newest_evicted.is_some_and(|at| at >= cutoff);
        let mut events = Vec::new();
        let mut size = 0;
        let mut next = None;
        for (i, (event, bytes)) in self.entries.range(start..end).enumerate().rev() {
            if event.at < cutoff
                || event.data.get(&request.query.field).and_then(Value::as_str)
                    != Some(&request.query.value)
                || !defer.matches(event)
                || request.deferred_value.as_ref().is_some_and(|value| {
                    event.data.get(&defer.field).and_then(Value::as_str) != Some(value)
                })
            {
                continue;
            }
            let cursor = oldest + (start + i) as u64 + 1;
            // Account for the ordinal and pair wrapper alongside the event.
            let bytes = bytes + cursor.ilog10() as usize + 4;
            if events.len() == BATCH_EVENTS || (size + bytes > BATCH_BYTES && !events.is_empty()) {
                next = Some(cursor);
                break;
            }
            size += bytes;
            events.push((cursor, event.clone()));
        }
        Record::HistoryPage {
            id: request.id,
            next,
            gap,
            events,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        config::Config,
        protocol::{Channel, Role, Wire, WireBody, MAX_WIRE},
    };
    use serde_json::json;
    use std::io::Write;

    #[test]
    fn skips_long_deferred_runs_and_keeps_live_events() {
        let mut history = History::new(1_000);
        let defer = Defer {
            field: "class".into(),
            values: vec!["detail".into()],
        };
        for _ in 0..900 {
            history.push(Event {
                at: 10,
                data: json!({"class": "detail"}),
            });
        }
        history.push(Event {
            at: 10,
            data: json!({"class": "summary"}),
        });
        let snapshot = history.head();
        history.push(Event {
            at: 11,
            data: json!({"class": "detail"}),
        });
        let cutoff = Some((0, snapshot));
        assert!(matches!(history.replay_batch(0, cutoff, Some(&defer)),
            Some(Record::Events { cursor: 901, events }) if events.len() == 1));
        assert!(
            matches!(history.replay_batch(0, Some((0, 900)), Some(&defer)),
            Some(Record::Events { cursor: 900, events }) if events.is_empty())
        );
        assert!(
            matches!(history.replay_batch(snapshot, cutoff, Some(&defer)),
            Some(Record::Events { cursor: 902, events }) if events.len() == 1)
        );
        assert!(matches!(history.batch(0, cutoff),
            Some(Record::Events { cursor: 64, events }) if events.len() == 64));
    }

    #[test]
    fn pages_by_exact_match_with_snapshot_and_time_bounds() {
        use crate::protocol::HistoryMatch;
        let mut history = History::new(180);
        let defer = Defer {
            field: "class".into(),
            values: vec!["detail".into(), "trace".into()],
        };
        let expected: Vec<_> = (1..=180)
            .rev()
            .filter(|i| i % 6 != 0 && i % 5 != 0 && i % 7 != 0)
            .collect();
        for i in 1..=181 {
            history.push(Event {
                at: if i % 6 == 0 { 9 } else { 10 },
                data: json!({
                    "class": if i % 7 == 0 { "trace" } else { "detail" },
                    "key": if i % 5 == 0 { "target-extra" } else { "target" },
                    "payload": "x".repeat(300),
                }),
            });
        }
        let mut before = 180;
        let mut received = Vec::new();
        loop {
            let request = HistoryRequest {
                id: "a".repeat(64),
                query: HistoryMatch {
                    field: "key".into(),
                    value: "target".into(),
                },
                before,
                snapshot: 180,
                deferred_value: Some("detail".into()),
            };
            assert!(request.valid(&defer, 180));
            let page = history.page(request, &defer, 0, 10);
            assert!(serde_json::to_vec(&page).unwrap().len() <= MAX_PLAINTEXT);
            let Record::HistoryPage {
                next, events, gap, ..
            } = page
            else {
                unreachable!()
            };
            assert!(gap); // The first in-window match was evicted after view.
            assert!(!events.is_empty() && events.len() <= 64);
            received.extend(events.into_iter().map(|(position, _)| position));
            let Some(next) = next else { break };
            assert!(next < before);
            before = next;
        }
        assert_eq!(
            received,
            expected.into_iter().filter(|&i| i != 1).collect::<Vec<_>>()
        );
    }

    #[test]
    fn largest_deferred_event_fits_a_history_page() {
        use crate::protocol::HistoryMatch;
        let mut history = History::new(3);
        history.head = u64::MAX - 2;
        let mut event = Event {
            at: 10,
            data: json!({"f": "v", "text": ""}),
        };
        let base = serde_json::to_vec(&event).unwrap().len();
        event.data["text"] = json!("x".repeat(MAX_EVENT - base));
        history.push(event.clone());
        history.push(event);
        let defer = Defer {
            field: "f".into(),
            values: vec!["v".into()],
        };
        let page = history.page(
            HistoryRequest {
                id: "a".repeat(64),
                query: HistoryMatch {
                    field: "f".into(),
                    value: "v".into(),
                },
                before: u64::MAX,
                snapshot: u64::MAX,
                deferred_value: None,
            },
            &defer,
            u64::MAX - 2,
            0,
        );
        assert!(serde_json::to_vec(&page).unwrap().len() <= MAX_PLAINTEXT);
    }

    #[test]
    fn forwards_long_japanese_messages_in_sealed_batches() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("activity.jsonl");
        let message = json!({
            "id": "m1", "from": "bot", "text": "日".repeat(6_000),
            "task": "t1", "repo": "livetail", "kind": "investigate", "truncated": false,
        });
        let line = json!({"type": "message", "message": message, "extra": true});
        std::fs::write(&path, format!("{line}\n")).unwrap();
        let config = Config::default();
        let filter = Filter {
            fields: Some(["type".into(), "message".into()].into()),
            string_chars: config.string_chars,
            timestamp_field: config.timestamp_field,
        };
        let mut tails = Tails::new(vec![path], filter, 1).unwrap();
        let mut history = History::new(4);
        let after = u64::MAX - 2;
        history.head = after;
        tails.poll(&mut history);
        history.push(Event {
            at: 1,
            data: json!({}),
        });

        let record = history.batch(after, None).unwrap();
        let Record::Events { cursor, events } = &record else {
            panic!("expected events");
        };
        assert_eq!(*cursor, after + 1);
        assert_eq!(events.len(), 1);
        let event = &events[0];
        let bytes = serde_json::to_vec(event).unwrap().len();
        assert!((MAX_EVENT - 2..=MAX_EVENT).contains(&bytes));
        let text = event.data["message"]["text"].as_str().unwrap();
        let prefix = text.strip_suffix('…').unwrap();
        assert!(prefix.chars().count() < 6_000);
        assert!(line["message"]["text"]
            .as_str()
            .unwrap()
            .starts_with(prefix));
        let mut expected = line["message"].clone();
        expected["text"] = json!(text);
        assert_eq!(event.data, json!({"type": "message", "message": expected}));

        assert!(serde_json::to_vec(&record).unwrap().len() <= MAX_PLAINTEXT);
        let mut server = Channel::derive(&[1; 32], None, &[2; 32], [3; 32], Role::Server);
        let mut client = Channel::derive(&[1; 32], None, &[2; 32], [3; 32], Role::Client);
        let frame = server.seal(&record).unwrap();
        let wire = Wire::bytes(WireBody::Sealed { frame }).unwrap();
        assert!(wire.len() <= MAX_WIRE);
        let WireBody::Sealed { frame } = Wire::parse(&wire).unwrap() else {
            panic!("expected sealed frame");
        };
        let opened: Value = client.open(frame).unwrap();
        assert_eq!(opened, serde_json::to_value(record).unwrap());
        let Record::Events { cursor, events } = history.batch(after + 1, None).unwrap() else {
            panic!("expected events");
        };
        assert_eq!(cursor, u64::MAX);
        assert_eq!(events.len(), 1);
    }

    #[test]
    fn includes_the_ellipsis_in_the_character_limit() {
        let filter = Filter {
            fields: None,
            string_chars: Config::default().string_chars,
            timestamp_field: "timestamp".into(),
        };
        let at_limit = "x".repeat(8_192);
        for (text, expected) in [
            (at_limit.clone(), at_limit.clone()),
            (format!("{at_limit}日"), format!("{}…", "x".repeat(8_191))),
        ] {
            let line = json!({"nested": [{"text": text}]}).to_string();
            let event = filter.event(line.as_bytes(), 1, None).unwrap();
            assert_eq!(event.data["nested"][0]["text"], expected);
        }
    }

    #[test]
    fn shrinks_strings_in_order_of_serialized_size_and_keeps_keys() {
        let filter = Filter {
            fields: None,
            string_chars: Config::default().string_chars,
            timestamp_field: "timestamp".into(),
        };
        let key = "k".repeat(MAX_EVENT - 100);
        let line = json!({(key.clone()): ["\0".repeat(4_000), "\\\n日".repeat(2_000), "ok"]});
        let event = filter.event(line.to_string().as_bytes(), 1, None).unwrap();
        assert_eq!(event.data[&key][0], "…");
        let text = event.data[&key][1].as_str().unwrap();
        assert!(text.starts_with("\\\n日") && text.ends_with('…'));
        assert_eq!(event.data[&key][2], "ok");
        let bytes = serde_json::to_vec(&event).unwrap().len();
        assert!((MAX_EVENT - 2..=MAX_EVENT).contains(&bytes));

        let too_large = json!({("k".repeat(MAX_EVENT)): "shortenable"}).to_string();
        assert!(filter.event(too_large.as_bytes(), 1, None).is_none());
    }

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
    fn ends_a_filtered_replay_at_the_snapshot_cursor_before_live_events() {
        let mut history = History::new(8);
        for at in [10, 1] {
            history.push(Event {
                at,
                data: json!({}),
            });
        }
        let through = history.head();
        history.push(Event {
            at: 2,
            data: json!({}),
        });

        let cutoff = Some((5, through));
        let Record::Events { cursor, events } = history.batch(1, cutoff).unwrap() else {
            panic!()
        };
        assert_eq!(cursor, through);
        assert!(events.is_empty());

        let Record::Events { cursor, events } = history.batch(cursor, cutoff).unwrap() else {
            panic!()
        };
        assert_eq!(cursor, history.head());
        assert_eq!(events[0].at, 2);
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
    fn merges_file_snapshots_before_applying_history_limits_and_resumes_across_sources() {
        let dir = tempfile::tempdir().unwrap();
        let timestamp = now() * 1_000;
        let paths: Vec<_> = ["jobs", "changes", "usage"]
            .map(|stem| dir.path().join(format!("{stem}.jsonl")))
            .into();
        for (path, offsets) in paths.iter().zip([[300, 100], [200, 400], [500, 600]]) {
            let mut file = File::create(path).unwrap();
            writeln!(
                file,
                "{}",
                json!({"at": timestamp - 7_200_000, "id": "old"})
            )
            .unwrap();
            for offset in offsets {
                writeln!(file, "{}", json!({"at": timestamp + offset, "id": offset})).unwrap();
            }
        }
        let mut tails = Tails::new(
            paths.clone(),
            Filter {
                fields: Some(["id".to_owned()].into()),
                string_chars: 2,
                timestamp_field: "at".into(),
            },
            1,
        )
        .unwrap();
        let mut history = History::new(4);
        tails.replay(&mut history);
        assert_eq!(history.head(), 6);
        assert_eq!(history.start(None, None, timestamp), (2, true));
        let (start, gap) = history.start(None, None, timestamp + 400);
        assert_eq!((start, gap), (3, false));
        let Record::Events { cursor, events } = history
            .batch(start, Some((timestamp + 400, history.head())))
            .unwrap()
        else {
            panic!()
        };
        assert_eq!(cursor, 6);
        assert_eq!(
            events
                .iter()
                .map(|event| event.at - timestamp)
                .collect::<Vec<_>>(),
            [400, 500, 600]
        );
        assert_eq!(events[0].data, json!({"id": 400, "file": "changes"}));
        assert_eq!(events[1].data, json!({"id": 500, "file": "usage"}));
        writeln!(
            OpenOptions::new().append(true).open(&paths[1]).unwrap(),
            "{}",
            json!({"at": timestamp + 800, "id": 800, "file": "upstream"})
        )
        .unwrap();
        writeln!(
            OpenOptions::new().append(true).open(&paths[0]).unwrap(),
            "{}",
            json!({"at": timestamp + 900, "id": 900})
        )
        .unwrap();
        tails.poll(&mut history);
        assert_eq!(
            history.start(Some(&history.stream), Some(cursor), timestamp),
            (6, false)
        );
        let Record::Events { cursor, events } = history.batch(cursor, None).unwrap() else {
            panic!()
        };
        assert_eq!(cursor, 8);
        assert_eq!(
            events.iter().map(|event| &event.data).collect::<Vec<_>>(),
            [
                &json!({"id":800,"_file":"changes"}),
                &json!({"id":900,"file":"jobs"})
            ]
        );
    }

    #[test]
    fn tags_multi_file_events_without_replacing_their_file_field() {
        let dir = tempfile::tempdir().unwrap();
        let jobs = dir.path().join("jobs.jsonl");
        let changes = dir.path().join("deploy.changes.jsonl");
        let data = json!({"id": 1, "file": "original", "_file": "reserved"});
        std::fs::write(&jobs, format!("{data}\n")).unwrap();
        std::fs::write(&changes, "{}\n").unwrap();
        let filter = Filter {
            fields: None,
            string_chars: 512,
            timestamp_field: "at".into(),
        };
        let mut tails = Tails::new(vec![jobs.clone(), changes.clone()], filter.clone(), 1).unwrap();
        let mut history = History::new(10);
        tails.replay(&mut history);
        assert!(history.entries.iter().any(|(event, _)| event.data
            == json!({
                "id": 1, "file": "original", "_file": "jobs"
            })));
        assert!(history
            .entries
            .iter()
            .any(|(event, _)| event.data == json!({"file": "deploy.changes"})));
        let mut single = Tails::new(vec![jobs.clone()], filter.clone(), 1).unwrap();
        let mut history = History::new(10);
        single.poll(&mut history);
        assert_eq!(history.entries[0].0.data, data);
        let mut fresh = Tails::new(vec![jobs, changes.clone()], filter, 0).unwrap();
        let mut history = History::new(10);
        fresh.replay(&mut history);
        assert_eq!(history.head(), 0);
        writeln!(
            OpenOptions::new().append(true).open(changes).unwrap(),
            "{{}}"
        )
        .unwrap();
        fresh.poll(&mut history);
        assert_eq!(history.entries[0].0.data, json!({"file": "deploy.changes"}));
    }

    #[test]
    fn merges_snapshots_larger_than_a_poll_in_event_time_order() {
        let dir = tempfile::tempdir().unwrap();
        let timestamp = now() * 1_000;
        let paths = vec![
            dir.path().join("jobs.jsonl"),
            dir.path().join("usage.jsonl"),
        ];
        let count = 24_000;
        for (source, path) in paths.iter().enumerate() {
            let mut file = std::io::BufWriter::new(File::create(path).unwrap());
            for index in (0..count / 2).rev() {
                let at = timestamp + index * 2 + source as u64;
                writeln!(file, "{{\"at\":{at},\"type\":\"sample\",\"total\":11}}").unwrap();
            }
            file.flush().unwrap();
        }
        let filter = Filter {
            fields: None,
            string_chars: 512,
            timestamp_field: "at".into(),
        };
        let mut tails = Tails::new(paths, filter, 1).unwrap();
        let mut history = History::new(count as usize);
        tails.replay(&mut history);
        assert_eq!(history.head(), count);
        assert_eq!(history.oldest_cursor(), 0);
        assert!(history
            .entries
            .iter()
            .enumerate()
            .all(|(index, (event, _))| {
                let expected = if index % 2 == 0 { "jobs" } else { "usage" };
                event.at == timestamp + index as u64 && event.data["file"] == expected
            }));
        tails.poll(&mut history);
        assert_eq!(history.head(), count);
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
                string_chars: 2,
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
            [json!({"type":"s…", "text":"é日"}), json!({"type":"f…"})]
        );
        std::fs::write(&path, "{\"type\":\"queued\",\"extra\":42}\n").unwrap();
        tail.poll(|event| events.push(event.data)).unwrap();
        assert_eq!(events.last().unwrap(), &json!({"type":"q…"}));
    }
}

use anyhow::Result;
use livetail::{
    config::Config,
    protocol::Record,
    share_protocol::{Request, RequestKind, ShareKeys},
    state::now_millis,
    tail::History,
};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    time::{Duration, Instant},
};

const HEAD_INTERVAL: Duration = Duration::from_secs(3);
const DIAGNOSTICS_INTERVAL: Duration = Duration::from_secs(10);
const LEASE: Duration = Duration::from_secs(30);
const HISTORY_INTERVAL: Duration = Duration::from_millis(40);
const JOIN_INTERVAL: Duration = Duration::from_secs(1);
const SNAPSHOT_POSITIONS: usize = 256;
const SNAPSHOT_BYTES: usize = 512 * 1024;
const HISTORY_PAGES_PER_SECOND: usize = 120;
const PRESENCE_REPLIES_PER_SECOND: usize = 120;

type SendFrame<'a> = dyn FnMut(&str, &[u8]) -> Result<()> + 'a;

struct Viewer {
    node: String,
    seen: Instant,
    join_seq: u64,
    history_seq: Option<u64>,
    next_history: Instant,
}

#[derive(Debug, PartialEq, Eq)]
enum Join {
    Admitted,
    Renewed,
    Full,
    StaleSequence,
    TooSoon,
    InvalidBeacon,
    RateLimited,
}

impl Join {
    fn reason(&self) -> &'static str {
        match self {
            Self::Admitted => "admitted",
            Self::Renewed => "renewed",
            Self::Full => "full",
            Self::StaleSequence => "staleSequence",
            Self::TooSoon => "tooSoon",
            Self::InvalidBeacon => "invalidBeacon",
            Self::RateLimited => "rateLimited",
        }
    }

    fn accepted(&self) -> Option<bool> {
        match self {
            Self::Admitted | Self::Renewed => Some(true),
            Self::Full => Some(false),
            _ => None,
        }
    }
}

#[derive(Default)]
struct Diagnostics {
    joins: BTreeMap<&'static str, u64>,
    invalid_requests: u64,
    presence_sent: u64,
    head_broadcasts: u64,
    live_broadcasts: u64,
    send_errors: u64,
}

struct Budget {
    until: Instant,
    used: usize,
}

impl Budget {
    fn new(at: Instant) -> Self {
        Self { until: at, used: 0 }
    }

    fn take(&mut self, at: Instant, limit: usize) -> bool {
        if at >= self.until {
            self.until = at + Duration::from_secs(1);
            self.used = 0;
        }
        if self.used >= limit {
            return false;
        }
        self.used += 1;
        true
    }
}

pub struct Share {
    keys: ShareKeys,
    limit: usize,
    viewers: HashMap<String, Viewer>,
    history_budget: Budget,
    presence_budget: Budget,
    cursor: u64,
    revision: u64,
    beacon: u64,
    next_head: Instant,
    reported: usize,
    retry: Option<Instant>,
    diag: Diagnostics,
    next_diag: Instant,
}

impl Share {
    pub fn new(limit: usize, cursor: u64, at: Instant) -> Self {
        Self {
            keys: ShareKeys::generate(),
            limit,
            viewers: HashMap::new(),
            history_budget: Budget::new(at),
            presence_budget: Budget::new(at),
            cursor,
            revision: 0,
            beacon: 0,
            next_head: at,
            reported: 0,
            retry: None,
            diag: Diagnostics::default(),
            next_diag: at,
        }
    }

    pub fn limit(&self) -> usize {
        self.limit
    }

    pub fn room(&self) -> &str {
        self.keys.room()
    }
    pub fn invite(&self) -> String {
        self.keys.invite()
    }

    pub fn updated_view(&mut self, at: Instant) {
        self.revision += 1;
        self.next_head = at;
    }

    pub fn join_failed(&mut self, at: Instant) {
        self.retry = Some(at + Duration::from_secs(5));
    }

    pub fn rejoin(&mut self, at: Instant) -> bool {
        if self.retry.is_some_and(|deadline| at >= deadline) {
            self.retry = None;
            return true;
        }
        false
    }

    fn send(&mut self, host: &str, to: &str, value: Value, send: &mut SendFrame) -> Result<()> {
        send(to, &self.keys.seal(host, &value)?)
    }

    pub fn close(&mut self, host: &str, send: &mut SendFrame) -> Result<()> {
        self.send(host, "", json!({"t": "closed"}), send)
    }

    pub fn tick(
        &mut self,
        host: &str,
        config: &Config,
        history: &History,
        at: Instant,
        send: &mut SendFrame,
    ) {
        self.expire(at);
        if self.reported != self.viewers.len() {
            self.reported = self.viewers.len();
            eprintln!("Shared viewers: {}/{}", self.reported, self.limit);
        }
        if at >= self.next_head {
            self.next_head = at + HEAD_INTERVAL;
            self.beacon += 1;
            if self.send(host, "", json!({
                "t": "head", "stream": history.stream, "head": history.head(),
                "oldest": history.oldest_cursor(), "beacon": self.beacon, "revision": self.revision, "settings": config.view,
            }), send).is_ok() {
                self.diag.head_broadcasts += 1;
            } else {
                self.diag.send_errors += 1;
            }
        }
        if self.live(host, history, send).is_err() {
            self.diag.send_errors += 1;
        }
    }

    pub fn diagnostics(
        &mut self,
        at: Instant,
        neighbors: impl FnOnce() -> HashSet<String>,
    ) -> Option<Value> {
        if at < self.next_diag {
            return None;
        }
        self.next_diag = at + DIAGNOSTICS_INTERVAL;
        let neighbors = neighbors();
        Some(json!({
            "at": now_millis(),
            "viewers": self.viewers.len(),
            "directNeighbors": neighbors.len(),
            "directViewers": self.viewers.values().filter(|viewer| neighbors.contains(&viewer.node)).count(),
            "joins": self.diag.joins,
            "invalidRequests": self.diag.invalid_requests,
            "presenceSent": self.diag.presence_sent,
            "headBroadcasts": self.diag.head_broadcasts,
            "liveBroadcasts": self.diag.live_broadcasts,
            "sendErrors": self.diag.send_errors,
        }))
    }

    fn live(&mut self, host: &str, history: &History, send: &mut SendFrame) -> Result<()> {
        self.cursor = self.cursor.max(history.oldest_cursor());
        // Bound work per tick. The retained history path repairs skipped or dropped broadcasts.
        for _ in 0..8 {
            let start = self.cursor;
            let Some(Record::Events {
                cursor: end,
                events,
            }) = history.batch(start, None)
            else {
                break;
            };
            self.cursor = end;
            self.send(host, "", json!({"t": "live", "stream": history.stream, "start": start, "end": end, "events": events}), send)?;
            self.diag.live_broadcasts += 1;
        }
        Ok(())
    }

    fn expire(&mut self, at: Instant) {
        self.viewers
            .retain(|_, viewer| at.duration_since(viewer.seen) < LEASE);
    }

    fn join(&mut self, session: &str, from: &str, seq: u64, at: Instant) -> Join {
        self.expire(at);
        if let Some(viewer) = self.viewers.get_mut(session) {
            if seq <= viewer.join_seq
                || viewer
                    .history_seq
                    .is_some_and(|previous| seq <= previous && from != viewer.node)
            {
                return Join::StaleSequence;
            }
            if at.duration_since(viewer.seen) < JOIN_INTERVAL {
                return Join::TooSoon;
            }
            if from != viewer.node {
                viewer.node = from.to_owned();
                viewer.history_seq = Some(seq);
            }
            viewer.seen = at;
            viewer.join_seq = seq;
            return Join::Renewed;
        }
        if self.viewers.len() >= self.limit {
            return Join::Full;
        }
        self.viewers.insert(
            session.to_owned(),
            Viewer {
                node: from.to_owned(),
                seen: at,
                join_seq: seq,
                history_seq: None,
                next_history: at,
            },
        );
        Join::Admitted
    }

    pub fn request(
        &mut self,
        from: &str,
        data: &[u8],
        config: &Config,
        history: &History,
        at: Instant,
    ) -> Option<Value> {
        let Ok(Request {
            session,
            seq,
            beacon,
            kind,
        }) = self.keys.request(from, data)
        else {
            self.diag.invalid_requests += 1;
            return None;
        };
        let recent = beacon > 0 && beacon <= self.beacon && self.beacon - beacon <= 3;
        if matches!(kind, RequestKind::Join) {
            let outcome = if !recent {
                Join::InvalidBeacon
            } else if !self.presence_budget.take(at, PRESENCE_REPLIES_PER_SECOND) {
                Join::RateLimited
            } else {
                self.join(&session, from, seq, at)
            };
            *self.diag.joins.entry(outcome.reason()).or_default() += 1;
            let accepted = outcome.accepted()?;
            return Some(
                json!({"t": "presence", "session": session, "request": seq, "accepted": accepted}),
            );
        }
        let viewer = self.viewers.get_mut(&session)?;
        if !recent
            || viewer.node != from
            || at.duration_since(viewer.seen) >= LEASE
            || at < viewer.next_history
            || viewer.history_seq.is_some_and(|previous| seq <= previous)
            || !self.history_budget.take(at, HISTORY_PAGES_PER_SECOND)
        {
            return None;
        }
        viewer.next_history = at + HISTORY_INTERVAL;
        viewer.history_seq = Some(seq);
        Some(history_reply(history, config, &session, seq, kind))
    }

    pub fn reply(
        &mut self,
        host: &str,
        peer: &str,
        value: Value,
        send: &mut SendFrame,
    ) -> Result<()> {
        let presence = value["t"] == "presence";
        let result = self.send(host, peer, value, send);
        if result.is_err() {
            self.diag.send_errors += 1;
        } else if presence {
            self.diag.presence_sent += 1;
        }
        result
    }
}

fn history_reply(
    history: &History,
    config: &Config,
    session: &str,
    seq: u64,
    kind: RequestKind,
) -> Value {
    let head = history.head();
    let wall_cutoff = now_millis().saturating_sub(config.history_hours * 3_600_000);
    if let RequestKind::History {
        stream,
        after,
        through,
        cutoff,
    } = &kind
    {
        if stream == &history.stream
            && *after >= history.oldest_cursor()
            && *after < *through
            && *through <= head
        {
            let filter = cutoff.map_or(0, |cutoff| cutoff.min(now_millis()));
            if let Some(Record::Events {
                cursor: end,
                events,
            }) = history.batch(*after, Some((filter, *through)))
            {
                return json!({"t": "history", "session": session, "request": seq, "stream": history.stream,
                    "start": after, "end": end, "events": events});
            }
        }
    }
    let (start, evicted) = history.start(None, None, wall_cutoff);
    let start = start.max(history.recent_cursor(SNAPSHOT_POSITIONS, SNAPSHOT_BYTES));
    json!({"t": "snapshot", "session": session, "request": seq, "stream": history.stream,
        "start": start, "head": head, "cutoff": wall_cutoff, "gap": evicted || matches!(kind, RequestKind::History { .. })})
}

#[cfg(test)]
mod tests {
    use super::*;
    use livetail::{
        protocol::{encode, Event, MAX_PLAINTEXT, MAX_WIRE},
        tail::{Filter, Tails},
    };

    fn sample(limit: usize, count: u64) -> History {
        let mut history = History::new(limit);
        for id in 0..count {
            history.push(Event {
                at: now_millis(),
                data: json!({"id": id}),
            });
        }
        history
    }

    #[test]
    fn broadcasts_each_live_batch_once_even_with_multiple_viewers() {
        let at = Instant::now();
        let mut share = Share::new(30, 1, at);
        for id in 0..30 {
            assert_eq!(share.join(&id.to_string(), "viewer", 1, at), Join::Admitted);
        }
        let history = sample(200, 67);
        let mut sent = Vec::new();
        let mut mock_send = |to: &str, data: &[u8]| {
            assert_eq!(to, "");
            sent.push(data.to_vec());
            Ok(())
        };
        share.live("host", &history, &mut mock_send).unwrap();
        share.live("host", &history, &mut mock_send).unwrap();
        assert_eq!(sent.len(), 2);
        assert_eq!(share.diag.live_broadcasts, 2);
        assert_eq!(share.cursor, 67);
        let first: Value = serde_json::from_slice(&sent[0]).unwrap();
        let last: Value = serde_json::from_slice(&sent[1]).unwrap();
        assert_eq!(first["t"], "share_host");
        assert_eq!(last["t"], "share_host");
        assert_ne!(first["nonce"], last["nonce"]);
    }

    #[test]
    fn sends_a_maximum_size_event_in_shared_live_and_history_frames() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("events.jsonl");
        let line = json!({"text": format!("{}{}", "日".repeat(5_000), "x".repeat(3_000))});
        std::fs::write(&path, format!("{line}\n")).unwrap();
        let config = Config::default();
        let filter = Filter {
            fields: None,
            string_chars: config.string_chars,
            timestamp_field: config.timestamp_field.clone(),
        };
        let mut history = History::new(4);
        Tails::new(vec![path], filter, 1)
            .unwrap()
            .poll(&mut history);
        let mut share = Share::new(1, 0, Instant::now());
        share
            .live("host", &history, &mut |to, wire| {
                assert_eq!(to, "");
                assert!(wire.len() <= MAX_WIRE);
                Ok(())
            })
            .unwrap();
        assert_eq!(share.diag.live_broadcasts, 1);
        assert_eq!(share.cursor, 1);

        let mut reply = history_reply(
            &history,
            &config,
            &encode([1; 16]),
            (1 << 53) - 1,
            RequestKind::History {
                stream: history.stream.clone(),
                after: 0,
                through: 1,
                cutoff: None,
            },
        );
        assert_eq!(reply["t"], "history");
        assert_eq!(reply["events"].as_array().unwrap().len(), 1);
        // Exercise the maximum decimal widths of both cursor fields.
        reply["start"] = json!(u64::MAX - 1);
        reply["end"] = json!(u64::MAX);
        assert_eq!(serde_json::to_vec(&reply).unwrap().len(), MAX_PLAINTEXT);
        share
            .reply("host", "viewer", reply, &mut |to, wire| {
                assert_eq!(to, "viewer");
                assert!(wire.len() <= MAX_WIRE);
                Ok(())
            })
            .unwrap();
    }

    #[test]
    fn renews_an_existing_session_when_full_and_expires_its_lease() {
        let at = Instant::now();
        let mut share = Share::new(1, 0, at);
        assert_eq!(share.join("session1", "one", 1, at), Join::Admitted);
        assert_eq!(share.join("session2", "one", 1, at), Join::Full);
        assert_eq!(share.join("session1", "one", 2, at), Join::TooSoon);
        assert_eq!(
            share.join("session1", "one", 2, at + JOIN_INTERVAL),
            Join::Renewed
        );
        let reload = at + JOIN_INTERVAL * 2;
        assert_eq!(share.join("session1", "two", 7, reload), Join::Renewed);
        assert_eq!(share.viewers.len(), 1);
        assert_eq!(share.viewers["session1"].node, "two");
        assert_eq!(
            share.join("session1", "one", 6, reload),
            Join::StaleSequence
        );
        assert_eq!(share.join("session2", "one", 2, at + LEASE), Join::Full);
        assert_eq!(
            share.join("session2", "one", 3, reload + LEASE),
            Join::Admitted
        );
    }

    #[test]
    fn reports_room_topology_and_cumulative_counters_on_schedule() {
        use hkdf::Hkdf;
        use hmac::{Hmac, Mac};
        use livetail::protocol::{decode, encode};
        use sha2::Sha256;

        let at = Instant::now();
        let mut share = Share::new(1, 0, at);
        let config = Config::default();
        let history = sample(50, 1);
        let mut send = |_: &str, _: &[u8]| Ok(());
        share.tick("host", &config, &history, at, &mut send);
        let room = share.room().to_owned();
        let invite = share.invite();
        let key = decode::<32>(invite.split('.').nth_back(1).unwrap()).unwrap();
        let mut mac_key = [0; 32];
        Hkdf::<Sha256>::new(None, &key)
            .expand(b"livetail/share/v2/request", &mut mac_key)
            .unwrap();
        let mut join = |peer: &str, session: u8, seq, beacon, at| {
            let session = encode([session; 16]);
            let body =
                json!({"t": "join", "session": session, "seq": seq, "beacon": beacon}).to_string();
            let mut mac = Hmac::<Sha256>::new_from_slice(&mac_key).unwrap();
            mac.update(format!("livetail/share/v2/request\0{room}\0{peer}\0").as_bytes());
            mac.update(body.as_bytes());
            let wire = json!({"v": 2, "t": "share_request", "body": body, "mac": encode(mac.finalize().into_bytes())});
            if let Some(reply) =
                share.request(peer, wire.to_string().as_bytes(), &config, &history, at)
            {
                share.reply("host", peer, reply, &mut send).unwrap();
            }
        };
        join("viewer", 1, 1, 1, at);
        join("viewer", 1, 1, 1, at);
        join("viewer", 1, 2, 1, at);
        join("viewer", 1, 2, 1, at + JOIN_INTERVAL);
        join("other", 2, 1, 1, at);
        join("other", 2, 2, 0, at);
        assert!(share
            .request("other", b"bad", &config, &history, at)
            .is_none());
        let neighbors = || HashSet::from(["viewer".into(), "other".into()]);
        let diag = share.diagnostics(at, neighbors).unwrap();
        assert_eq!(diag["directNeighbors"], 2);
        assert_eq!(diag["directViewers"], 1);
        assert_eq!(
            diag["joins"],
            json!({"admitted": 1, "renewed": 1, "full": 1, "tooSoon": 1, "staleSequence": 1, "invalidBeacon": 1})
        );
        assert_eq!(diag["invalidRequests"], 1);
        assert_eq!(diag["presenceSent"], 3);
        assert_eq!(diag["headBroadcasts"], 1);
        assert_eq!(diag["liveBroadcasts"], 1);
        assert!(share
            .diagnostics(at + JOIN_INTERVAL, || panic!("too soon"))
            .is_none());
        assert_eq!(
            share
                .diagnostics(at + DIAGNOSTICS_INTERVAL, neighbors)
                .unwrap()["presenceSent"],
            3
        );
    }

    #[test]
    fn bounds_snapshot_bytes_and_history_reply_rate() {
        let mut history = History::new(256);
        for _ in 0..256 {
            history.push(Event {
                at: now_millis(),
                data: json!({"message": "x".repeat(8192 - 128)}),
            });
        }
        let first = history_reply(
            &history,
            &Config::default(),
            "session",
            1,
            RequestKind::Snapshot,
        );
        let start = first["start"].as_u64().unwrap();
        assert!((60..70).contains(&(history.head() - start)));
        let at = Instant::now();
        let mut budget = Budget::new(at);
        for _ in 0..HISTORY_PAGES_PER_SECOND {
            assert!(budget.take(at, HISTORY_PAGES_PER_SECOND));
        }
        assert!(!budget.take(at + Duration::from_millis(999), HISTORY_PAGES_PER_SECOND));
        assert!(budget.take(at + Duration::from_secs(1), HISTORY_PAGES_PER_SECOND));
    }

    #[test]
    fn repairs_retained_cursors_and_returns_a_bounded_snapshot_after_eviction() {
        let history = sample(300, 320);
        let cfg = Config::default();
        let query = |stream: &str, after| {
            history_reply(
                &history,
                &cfg,
                "viewer",
                1,
                RequestKind::History {
                    stream: stream.into(),
                    after,
                    through: 100,
                    cutoff: None,
                },
            )
        };
        let repair = query(&history.stream, 20);
        assert_eq!(repair["t"], "history");
        assert_eq!(repair["start"], 20);
        assert_eq!(repair["end"], 84);
        for snapshot in [query(&history.stream, 19), query("old-stream", 20)] {
            assert_eq!(snapshot["t"], "snapshot");
            assert_eq!(snapshot["gap"], true);
            assert_eq!(snapshot["start"], 64);
            assert_eq!(snapshot["head"], 320);
        }
    }
}

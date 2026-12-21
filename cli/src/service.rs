use crate::{
    attachments::Upload,
    config::{Config, ViewReload},
    inbox::{self, Inbox},
    ipc::{self, Command, Reply},
    net::{Incoming, Node, TransportOverrides},
    protocol::{
        decode, did, fingerprint, generate_code, pair_psk, room, transcript, valid_peer, Channel,
        Ephemeral, Record, Role, Wire, WireBody,
    },
    share::Share,
    state::{self, now, now_millis, Peer, Peers},
    tail::{History, Tails},
};
use anyhow::{ensure, Context, Result};
use ed25519_dalek::SigningKey;
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::mpsc::{Receiver, SyncSender, TryRecvError},
    time::{Duration, Instant},
};

const POLL_INTERVAL: Duration = Duration::from_millis(25);
const HANDSHAKE: Duration = Duration::from_secs(12);
const RESPONSE: Duration = Duration::from_secs(18);
const IDLE: Duration = Duration::from_secs(8);
const RATE_WINDOW: Duration = Duration::from_secs(15);
const PAIR_CONFIRMATION: Duration = Duration::from_secs(5);

type Address = (String, String);

struct Link {
    from: String,
    did: String,
    root: Option<String>,
    channel: Channel,
}

impl Link {
    fn send(&mut self, node: &Node, room: &str, record: Record) -> Result<()> {
        let frame = self.channel.seal(&record)?;
        node.send(room, &self.from, WireBody::Sealed { frame })
    }
}

struct Pairing {
    room: String,
    psk: [u8; 32],
    deadline: Instant,
    reply: SyncSender<Reply>,
    approval: Receiver<bool>,
    link: Option<Link>,
    local: bool,
    remote: bool,
    saved: Option<SavedPair>,
}

struct SavedPair {
    room: String,
    previous: Option<Peer>,
}

impl Pairing {
    fn finish(&self, message: &str, success: bool) {
        let message = message.to_owned();
        let _ = self.reply.try_send(if success {
            Reply::Done { message }
        } else {
            Reply::Error { message }
        });
    }
}

struct Pending {
    channel: Channel,
    deadline: Instant,
}

struct Active {
    link: Link,
    attachments: Option<crate::protocol::AttachmentLimits>,
    upload: Option<Upload>,
    cursor: Option<u64>,
    awaiting: Option<u64>,
    cutoff: Option<(u64, u64)>,
    updated: Instant,
    ping: bool,
}

impl Active {
    fn view(
        &mut self,
        node: &Node,
        room: &str,
        config: &Config,
        history: &History,
        stream: Option<&str>,
        cursor: Option<u64>,
    ) -> Result<()> {
        let cutoff = now_millis().saturating_sub(config.history_hours * 3_600_000);
        let (cursor, gap) = history.start(stream, cursor, cutoff);
        let replay_until = history.head();
        self.cursor = Some(cursor);
        self.cutoff = Some((cutoff, replay_until));
        self.link.send(
            node,
            room,
            Record::View {
                settings: config.view.clone(),
                stream: history.stream.clone(),
                cursor,
                gap,
                replay_until: Some(replay_until),
                requests: self.attachments.is_some(),
                attachments: self.attachments,
            },
        )
    }

    fn tick(&mut self, node: &Node, room: &str, config: &Config, history: &History) -> Result<()> {
        ensure!(self.updated.elapsed() < RESPONSE, "Browser did not respond");
        let Some(cursor) = self.cursor else {
            return Ok(());
        };
        if self.awaiting.is_some() || self.ping {
            return Ok(());
        }
        if cursor < history.oldest_cursor() {
            return self.view(
                node,
                room,
                config,
                history,
                Some(&history.stream),
                Some(cursor),
            );
        }
        if let Some(record @ Record::Events { cursor: sent, .. }) =
            history.batch(cursor, self.cutoff)
        {
            self.link.send(node, room, record)?;
            self.awaiting = Some(sent);
            self.updated = Instant::now();
        } else if self.updated.elapsed() >= IDLE {
            self.link.send(node, room, Record::Ping)?;
            self.ping = true;
            self.updated = Instant::now();
        }
        Ok(())
    }
}

struct Limit {
    failures: HashMap<Address, (Instant, u8)>,
    window: Instant,
    attempts: usize,
}

impl Limit {
    fn new() -> Self {
        Self {
            failures: HashMap::new(),
            window: Instant::now(),
            attempts: 0,
        }
    }

    fn admit(&mut self, address: &Address) -> bool {
        if self.window.elapsed() >= RATE_WINDOW {
            self.window = Instant::now();
            self.attempts = 0;
            self.failures
                .retain(|_, (instant, _)| instant.elapsed() < RATE_WINDOW);
        }
        if self.attempts >= 48
            || self
                .failures
                .get(address)
                .is_some_and(|(instant, n)| *n >= 4 && instant.elapsed() < RATE_WINDOW)
        {
            return false;
        }
        self.attempts += 1;
        true
    }

    fn failed(&mut self, address: Address) {
        // Keep global and per-address memory bounded, even with changing peer IDs.
        if self.failures.len() >= 128 && !self.failures.contains_key(&address) {
            return;
        }
        let entry = self
            .failures
            .entry(address)
            .or_insert_with(|| (Instant::now(), 0));
        if entry.0.elapsed() >= RATE_WINDOW {
            *entry = (Instant::now(), 0);
        }
        entry.1 = entry.1.saturating_add(1);
    }
}

struct Service {
    dir: PathBuf,
    config: Config,
    view_reload: ViewReload,
    node: Node,
    key: SigningKey,
    peers: Peers,
    rooms: HashMap<String, String>,
    room_retry: HashMap<String, Instant>,
    pairing: Option<Pairing>,
    pending: HashMap<Address, Pending>,
    active: HashMap<String, Active>,
    limit: Limit,
    history: History,
    inbox: Option<Inbox>,
    share: Option<Share>,
}

pub fn run(
    dir: &Path,
    config: Config,
    mut tails: Tails,
    request_inbox: Option<Inbox>,
    share_limit: Option<usize>,
    transport: TransportOverrides,
) -> Result<()> {
    let _lock = state::lock(dir)?;
    let key = state::identity(dir)?;
    let peers = Peers::load(dir)?;
    let node = Node::new(&transport)?;
    let inbox = ipc::listen(dir)?;
    let mut service = Service {
        dir: dir.into(),
        view_reload: ViewReload::new(Instant::now()),
        node,
        key,
        peers,
        rooms: HashMap::new(),
        room_retry: HashMap::new(),
        pairing: None,
        pending: HashMap::new(),
        active: HashMap::new(),
        limit: Limit::new(),
        history: History::new(config.history_events),
        config,
        inbox: request_inbox,
        share: None,
    };
    tails.replay(&mut service.history);
    for (did, peer) in service
        .peers
        .iter()
        .filter(|(_, peer)| now() < peer.expires)
    {
        let room = room(&peer.secret, false);
        service.node.join(&room);
        service.rooms.insert(room, did.clone());
    }
    state::announce(&service.key);
    if let Some(limit) = share_limit {
        println!("Shared invite: {}", service.open_share(limit));
    }
    let mut next_poll = Instant::now();
    loop {
        for cmd in inbox.try_iter().take(16) {
            service.command(cmd);
        }
        for _ in 0..64 {
            let Ok(event) = service.node.inbox.try_recv() else {
                break;
            };
            service.event(event);
        }
        if Instant::now() >= next_poll {
            tails.poll(&mut service.history);
            next_poll = Instant::now() + POLL_INTERVAL;
        }
        service.tick();
        // Wake on acknowledgments so replay batches do not wait for the file poll.
        if let Ok(event) = service
            .node
            .inbox
            .recv_timeout(next_poll.saturating_duration_since(Instant::now()))
        {
            service.event(event);
        }
    }
}

impl Service {
    fn open_share(&mut self, limit: usize) -> String {
        let at = Instant::now();
        if let Some(mut old) = self.share.take() {
            let room = old.room().to_owned();
            let _ = old.close(&self.node.id, &mut |peer, bytes| {
                self.node.send_bytes(&room, peer, bytes)
            });
            self.node.leave(&room);
        }
        let share = Share::new(limit, self.history.head(), at);
        self.node.join(share.room());
        let invite = share.invite();
        self.share = Some(share);
        eprintln!("Shared viewers: 0/{limit}");
        invite
    }

    fn command(&mut self, command: Command) {
        match command {
            Command::RotateShare { reply } => {
                let response = if let Some(share) = &self.share {
                    Reply::Done {
                        message: self.open_share(share.limit()),
                    }
                } else {
                    Reply::Error {
                        message: "Start livetail serve --share first".into(),
                    }
                };
                let _ = reply.try_send(response);
            }
            Command::Pair { reply, approval } => {
                if self.pairing.is_some() {
                    let _ = reply.try_send(Reply::Error {
                        message: "A pairing request is already active".into(),
                    });
                    return;
                }
                let code = generate_code();
                let psk = pair_psk(&code).expect("generated code");
                let room = room(&psk, true);
                self.node.join(&room);
                let seconds = self.config.pair_seconds;
                let _ = reply.try_send(Reply::Code { code, seconds });
                self.pairing = Some(Pairing {
                    room,
                    psk,
                    deadline: Instant::now() + Duration::from_secs(seconds),
                    reply,
                    approval,
                    link: None,
                    local: false,
                    remote: false,
                    saved: None,
                });
            }
            Command::Revoke { did, reply } => {
                let response = match self.revoke(&did) {
                    Ok(true) => Reply::Done {
                        message: format!("Revoked {did}"),
                    },
                    Ok(false) => Reply::Error {
                        message: "DID not found".into(),
                    },
                    Err(err) => Reply::Error {
                        message: err.to_string(),
                    },
                };
                let _ = reply.try_send(response);
            }
        }
    }

    fn revoke(&mut self, did: &str) -> Result<bool> {
        let Some(peer) = self.peers.revoke(&self.dir, did)? else {
            return Ok(false);
        };
        if let Some(inbox) = &mut self.inbox {
            inbox.forget(did);
        }
        self.drop_room(&room(&peer.secret, false), "Pair revoked");
        if self
            .pairing
            .as_ref()
            .is_some_and(|pair| pair.link.as_ref().is_some_and(|link| link.did == did))
        {
            self.end_pair("Pair revoked", false);
        }
        Ok(true)
    }

    fn drop_room(&mut self, room: &str, reason: &str) {
        if let Some(mut active) = self.active.remove(room) {
            let _ = active.link.send(
                &self.node,
                room,
                Record::Close {
                    reason: reason.into(),
                },
            );
        }
        self.rooms.remove(room);
        self.room_retry.remove(room);
        self.pending.retain(|(id, _), _| id != room);
        self.node.leave(room);
    }

    fn end_pair(&mut self, message: &str, success: bool) {
        if let Some(mut pair) = self.pairing.take() {
            let mut message = message;
            if !success {
                if let Some(link) = &mut pair.link {
                    if let Some(saved) = pair.saved.take() {
                        if self.rooms.contains_key(&saved.room) {
                            self.drop_room(&saved.room, message);
                        }
                        match self.peers.rollback_pair(
                            &self.dir,
                            &link.did,
                            &link.channel.pair_secret(),
                            saved.previous,
                        ) {
                            Ok(Some(previous)) if now() < previous.expires => {
                                let id = room(&previous.secret, false);
                                self.rooms.insert(id.clone(), link.did.clone());
                                self.node.join(&id);
                            }
                            Ok(_) => {}
                            Err(err) => {
                                eprintln!("Could not roll back pair: {err}");
                                message = "Could not roll back pair";
                            }
                        }
                    }
                    let _ = link.send(
                        &self.node,
                        &pair.room,
                        Record::Close {
                            reason: message.into(),
                        },
                    );
                }
            }
            pair.finish(message, success);
            self.pending.retain(|(room, _), _| room != &pair.room);
            self.node.leave(&pair.room);
        }
    }

    fn event(&mut self, event: Incoming) {
        if let Some(share) = self
            .share
            .as_mut()
            .filter(|share| share.room() == event.room)
        {
            let at = Instant::now();
            if event.event == mistlib::EVENT_ROOM_JOIN_FAILED {
                eprintln!("Could not join the shared room; retrying");
                share.join_failed(at);
            } else if event.event == mistlib::EVENT_RAW && event.from != self.node.id {
                if let Some(reply) =
                    share.request(&event.from, &event.data, &self.config, &self.history, at)
                {
                    let _ = share.reply(&self.node.id, &event.from, reply, &mut |peer, bytes| {
                        self.node.send_bytes(&event.room, peer, bytes)
                    });
                }
            }
            return;
        }
        let pairing = self
            .pairing
            .as_ref()
            .is_some_and(|pair| pair.room == event.room);
        if !pairing && !self.rooms.contains_key(&event.room) {
            return;
        }
        if event.event == mistlib::EVENT_ROOM_JOIN_FAILED {
            if pairing {
                self.end_pair("Could not join the encounter room", false);
            } else {
                eprintln!("Could not join a private room");
                // mistlib reports failures asynchronously. Remove stale state and rejoin on tick.
                self.active.remove(&event.room);
                self.room_retry
                    .insert(event.room.clone(), Instant::now() + Duration::from_secs(5));
                self.pending.retain(|(room, _), _| room != &event.room);
            }
            return;
        }
        if !valid_peer(&event.from) || event.from == self.node.id {
            return;
        }
        let address = (event.room, event.from);
        if event.event == mistlib::EVENT_PEER_DISCONNECTED {
            self.pending.remove(&address);
            if pairing {
                if let Some(pair) = &self.pairing {
                    if pair
                        .link
                        .as_ref()
                        .is_some_and(|link| link.from == address.1)
                    {
                        let saved = pair.saved.is_some();
                        if !saved {
                            self.end_pair("Browser disconnected", false);
                        }
                    }
                }
            } else if self
                .active
                .get(&address.0)
                .is_some_and(|active| active.link.from == address.1)
            {
                self.active.remove(&address.0);
            }
            return;
        }

        let Ok(body) = Wire::parse(&event.data) else {
            return;
        };
        match body {
            WireBody::Hello { key } => {
                if self.limit.admit(&address)
                    && self.pending.len() < 32
                    && !self.pending.contains_key(&address)
                    && self.hello(&address, &key, pairing).is_err()
                {
                    self.limit.failed(address);
                }
            }
            WireBody::Finish { frame } => {
                if let Some(pending) = self.pending.remove(&address) {
                    if self.finish(&address, pending, frame, pairing).is_err() {
                        self.limit.failed(address);
                    }
                }
            }
            WireBody::Sealed { frame } => {
                if pairing {
                    let Some(pair) = &mut self.pairing else {
                        return;
                    };
                    if Instant::now() >= pair.deadline {
                        return;
                    }
                    let Some(link) = pair.link.as_mut().filter(|link| link.from == address.1)
                    else {
                        return;
                    };
                    match link.channel.open(frame) {
                        Ok(Record::Approve { allow: true }) if !pair.remote => pair.remote = true,
                        Ok(Record::Approve { allow: false } | Record::Close { .. })
                            if pair.saved.is_none() =>
                        {
                            self.end_pair("Browser declined pairing", false)
                        }
                        Ok(Record::Stored) if pair.saved.is_some() => self.end_pair("Paired", true),
                        _ => self.end_pair("Invalid pairing record", false),
                    }
                } else if let Some(mut active) = self.active.remove(&address.0) {
                    if active.link.from != address.1 {
                        self.active.insert(address.0, active);
                        return;
                    }
                    if self.peers.allowed(&active.link.did, now()).is_some()
                        && self
                            .private_record(&address.0, &mut active, frame)
                            .unwrap_or(false)
                    {
                        self.active.insert(address.0, active);
                    }
                }
            }
            WireBody::Response { .. } => {}
        }
    }

    fn hello(&mut self, address: &Address, key: &str, pairing: bool) -> Result<()> {
        let (id, from) = address;
        let psk = if pairing {
            let pair = self
                .pairing
                .as_ref()
                .filter(|pair| pair.link.is_none() && Instant::now() < pair.deadline)
                .context("Invitation unavailable")?;
            &pair.psk
        } else {
            let did = self.rooms.get(id).context("Unknown room")?;
            &self
                .peers
                .allowed(did, now())
                .context("Peer expired")?
                .secret
        };
        let client = decode(key)?;
        let (ephemeral, public) = Ephemeral::new();
        let hash = transcript(id, from, &self.node.id, &client, &public)?;
        let mut channel = ephemeral.agree(client, psk, hash, Role::Server)?;
        let proof = channel.proof(&self.key);
        let frame = channel.seal(&proof)?;
        self.node.send(
            id,
            from,
            WireBody::Response {
                key: crate::protocol::encode(public),
                frame,
            },
        )?;
        self.pending.insert(
            address.clone(),
            Pending {
                channel,
                deadline: Instant::now() + HANDSHAKE,
            },
        );
        Ok(())
    }

    fn finish(
        &mut self,
        address: &Address,
        pending: Pending,
        frame: crate::protocol::Frame,
        pairing: bool,
    ) -> Result<()> {
        ensure!(Instant::now() < pending.deadline, "Handshake expired");
        let mut channel = pending.channel;
        let proof = channel.open(frame)?;
        let (key, root) = channel.verify_peer(proof, now_millis())?;
        let did = did(&key);
        let (room, from) = address;
        let link = Link {
            from: from.clone(),
            did: did.clone(),
            root,
            channel,
        };
        if pairing {
            let pair = self
                .pairing
                .as_mut()
                .filter(|pair| pair.link.is_none() && Instant::now() < pair.deadline)
                .context("Invitation unavailable")?;
            pair.reply.try_send(Reply::Verify {
                did,
                trusted_root: link
                    .root
                    .as_ref()
                    .is_some_and(|root| self.config.allow_roots.contains(root)),
                root: link.root.clone(),
                fingerprint: fingerprint(&key.to_bytes()),
                local_fingerprint: fingerprint(&self.key.verifying_key().to_bytes()),
                sas: link.channel.sas(),
            })?;
            pair.link = Some(link);
            self.pending.retain(|(id, _), _| id != room);
        } else {
            ensure!(
                self.rooms.get(room) == Some(&did) && self.peers.allowed(&did, now()).is_some(),
                "Browser DID not authorized"
            );
            if let Some(pair) = self
                .pairing
                .as_ref()
                .filter(|pair| pair.saved.as_ref().is_some_and(|saved| &saved.room == room))
            {
                ensure!(
                    Instant::now() < pair.deadline,
                    "Pairing confirmation expired"
                );
                self.end_pair("Paired", true);
            }
            self.active.insert(
                room.clone(),
                Active {
                    link,
                    attachments: self.inbox.as_ref().map(|inbox| inbox.store.limits),
                    upload: None,
                    cursor: None,
                    awaiting: None,
                    cutoff: None,
                    updated: Instant::now(),
                    ping: false,
                },
            );
        }
        Ok(())
    }

    fn private_record(
        &mut self,
        room: &str,
        active: &mut Active,
        frame: crate::protocol::Frame,
    ) -> Result<bool> {
        match active.link.channel.open(frame)? {
            Record::Ready { stream, cursor } if active.cursor.is_none() => active.view(
                &self.node,
                room,
                &self.config,
                &self.history,
                stream.as_deref(),
                cursor,
            )?,
            Record::Ack { cursor } if active.awaiting == Some(cursor) => {
                active.cursor = Some(cursor);
                active.awaiting = None;
            }
            Record::Pong if active.ping => active.ping = false,
            record @ (Record::Upload { .. } | Record::Chunk { .. }) => {
                let result = inbox::transfer(
                    self.inbox.as_mut(),
                    &active.link.did,
                    &mut active.upload,
                    record,
                    Instant::now(),
                );
                active.link.send(&self.node, room, result)?;
                return Ok(true);
            }
            Record::Request { id, text, files } => {
                let result = inbox::respond(
                    self.inbox.as_mut(),
                    &active.link.did,
                    id,
                    &text,
                    files,
                    Instant::now(),
                );
                active.link.send(&self.node, room, result)?;
                // Requests do not advance the stream or reset the response timer.
                return Ok(true);
            }
            Record::Close { .. } => return Ok(false),
            Record::Revoke => {
                self.revoke(&active.link.did)?;
                return Ok(false);
            }
            _ => anyhow::bail!("Unexpected private record"),
        }
        active.updated = Instant::now();
        Ok(true)
    }

    fn tick(&mut self) {
        self.pending
            .retain(|_, pending| Instant::now() < pending.deadline);
        let expired: Vec<_> = self
            .rooms
            .iter()
            .filter(|(_, did)| self.peers.allowed(did, now()).is_none())
            .map(|(room, did)| (room.clone(), did.clone()))
            .collect();
        for (room, did) in expired {
            if let Some(inbox) = &mut self.inbox {
                inbox.forget(&did);
            }
            self.drop_room(&room, "Pair expired");
        }
        self.room_retry.retain(|room, deadline| {
            if Instant::now() < *deadline {
                return true;
            }
            self.node.join(room);
            false
        });
        self.tick_pair();
        match self
            .view_reload
            .poll(&self.dir, &mut self.config.view, Instant::now())
        {
            Ok(true) => {
                if let Some(share) = &mut self.share {
                    share.updated_view(Instant::now());
                }
                self.active.retain(|room, active| {
                    active.cursor.is_none()
                        || active
                            .link
                            .send(
                                &self.node,
                                room,
                                Record::ViewUpdate {
                                    settings: self.config.view.clone(),
                                },
                            )
                            .is_ok()
                });
            }
            Ok(false) => {}
            Err(error) => eprintln!("View reload ignored: {error}"),
        }
        if let Some(share) = &mut self.share {
            let at = Instant::now();
            let room = share.room().to_owned();
            if share.rejoin(at) {
                self.node.join(&room);
            }
            share.tick(
                &self.node.id,
                &self.config,
                &self.history,
                at,
                &mut |peer, bytes| self.node.send_bytes(&room, peer, bytes),
            );
            if let Some(diag) = share.diagnostics(at, || self.node.neighbors(&room)) {
                eprintln!("Shared diagnostics: {diag}");
            }
        }
        self.active.retain(|room, active| {
            active
                .tick(&self.node, room, &self.config, &self.history)
                .is_ok()
        });
    }

    fn tick_pair(&mut self) {
        let Some(pair) = &mut self.pairing else {
            return;
        };
        if Instant::now() >= pair.deadline {
            let message = if pair.saved.is_some() {
                "Browser confirmation timed out"
            } else {
                "Pairing code expired"
            };
            self.end_pair(message, false);
            return;
        }
        if pair.saved.is_some() {
            return;
        }
        if !pair.local {
            match pair.approval.try_recv() {
                Ok(true) => {
                    pair.local = true;
                    let result = pair
                        .link
                        .as_mut()
                        .context("No authenticated browser")
                        .and_then(|link| {
                            link.send(&self.node, &pair.room, Record::Approve { allow: true })
                        });
                    if result.is_err() {
                        self.end_pair("Could not send approval", false);
                        return;
                    }
                }
                Ok(false) | Err(TryRecvError::Disconnected) => {
                    self.end_pair("Pairing declined", false);
                    return;
                }
                Err(TryRecvError::Empty) => {}
            }
        }
        if !pair.local || !pair.remote {
            return;
        }
        let Some(link) = &mut pair.link else { return };
        let expires = now() + self.config.peer_days * 86_400;
        let secret = link.channel.pair_secret();
        let did = link.did.clone();
        let previous = match self.peers.insert(
            &self.dir,
            did.clone(),
            Peer {
                secret,
                expires,
                root: link.root.clone(),
            },
        ) {
            Ok(old) => old,
            Err(err) => {
                eprintln!("Could not save pair: {err}");
                self.end_pair("Could not save pair", false);
                return;
            }
        };
        let id = room(&secret, false);
        let previous_room = previous.as_ref().map(|peer| room(&peer.secret, false));
        pair.saved = Some(SavedPair {
            room: id.clone(),
            previous,
        });
        pair.deadline = pair.deadline.min(Instant::now() + PAIR_CONFIRMATION);
        let sent = link
            .send(&self.node, &pair.room, Record::Paired { expires })
            .is_ok();
        if let Some(previous_room) = previous_room {
            self.drop_room(&previous_room, "Pair replaced");
        }
        if !sent {
            self.end_pair("Could not send pairing confirmation", false);
            return;
        }
        self.rooms.insert(id.clone(), did);
        self.node.join(&id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    #[test]
    fn rolls_back_unconfirmed_pairs_on_timeout() {
        for replacing in [false, true] {
            let dir = tempfile::tempdir().unwrap();
            let did = "did:test";
            let expires = now() + 1_000;
            let old_secret = [1; 32];
            let old_room = room(&old_secret, false);
            let mut peers = Peers::default();
            if replacing {
                peers
                    .insert(
                        dir.path(),
                        did.into(),
                        Peer {
                            secret: old_secret,
                            expires,
                            root: None,
                        },
                    )
                    .unwrap();
            }
            let (_, browser_key) = Ephemeral::new();
            let (host, _) = Ephemeral::new();
            let psk = [2; 32];
            let channel = host
                .agree(browser_key, &psk, [0; 32], Role::Server)
                .unwrap();
            let secret = channel.pair_secret();
            let new_room = room(&secret, false);
            let previous = peers
                .insert(
                    dir.path(),
                    did.into(),
                    Peer {
                        secret,
                        expires: expires + 1_000,
                        root: None,
                    },
                )
                .unwrap();
            let (reply, replies) = mpsc::sync_channel(1);
            let mut service = Service {
                dir: dir.path().into(),
                config: Config::default(),
                view_reload: ViewReload::new(Instant::now()),
                node: Node {
                    id: "host".into(),
                    inbox: mpsc::channel().1,
                },
                key: SigningKey::from_bytes(&[3; 32]),
                peers,
                rooms: [(new_room.clone(), did.into())].into(),
                room_retry: [(new_room.clone(), Instant::now())].into(),
                pairing: Some(Pairing {
                    room: room(&psk, true),
                    psk,
                    deadline: Instant::now(),
                    reply,
                    approval: mpsc::channel().1,
                    link: Some(Link {
                        from: "browser".into(),
                        did: did.into(),
                        root: None,
                        channel,
                    }),
                    local: true,
                    remote: true,
                    saved: Some(SavedPair {
                        room: new_room.clone(),
                        previous,
                    }),
                }),
                pending: HashMap::new(),
                active: HashMap::new(),
                limit: Limit::new(),
                history: History::new(1),
                inbox: None,
                share: None,
            };

            service.tick_pair();

            assert!(service.pairing.is_none());
            assert!(
                matches!(replies.try_recv().unwrap(), Reply::Error { message }
                if message == "Browser confirmation timed out")
            );
            assert!(!service.rooms.contains_key(&new_room));
            assert!(!service.room_retry.contains_key(&new_room));
            assert_eq!(service.rooms.contains_key(&old_room), replacing);
            let reloaded = Peers::load(dir.path()).unwrap();
            for peers in [&service.peers, &reloaded] {
                assert_eq!(
                    peers
                        .allowed(did, now())
                        .map(|peer| (peer.secret, peer.expires)),
                    replacing.then_some((old_secret, expires))
                );
            }
        }
    }
}

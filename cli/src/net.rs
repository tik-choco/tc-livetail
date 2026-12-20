use crate::protocol::{encode, random, Wire, WireBody, MAX_WIRE};
use anyhow::{ensure, Result};
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    slice, str,
    sync::{
        mpsc::{self, Receiver, SyncSender},
        OnceLock,
    },
};

pub struct Incoming {
    pub event: u32,
    pub room: String,
    pub from: String,
    pub data: Vec<u8>,
}

pub struct Node {
    pub id: String,
    pub inbox: Receiver<Incoming>,
}

#[derive(Default)]
pub struct TransportOverrides {
    pub max_connections: Option<u32>,
    pub hops: Option<u32>,
}

impl TransportOverrides {
    pub fn settings(&self) -> Value {
        let mut settings = json!({ "signaling": { "mode": "nostr_auto", "nostr": {
            "discoveryKind": 25049,
            "messageKind": 25050,
            "ttlSeconds": 600,
            "inviteSalt": "tik-choco-v1",
            "inviteCode": "tik-choco-public-v1",
        }}});
        if let Some(max_connections) = self.max_connections {
            settings["maxConnectionCount"] = json!(max_connections);
        }
        if let Some(hops) = self.hops {
            settings["hopCount"] = json!(hops);
        }
        settings
    }
}

static EVENTS: OnceLock<SyncSender<Incoming>> = OnceLock::new();

unsafe extern "C" fn event(
    event: u32,
    room: *const u8,
    room_len: usize,
    from: *const u8,
    from_len: usize,
    data: *const u8,
    data_len: usize,
) {
    if !matches!(
        event,
        mistlib::EVENT_RAW | mistlib::EVENT_PEER_DISCONNECTED | mistlib::EVENT_ROOM_JOIN_FAILED
    ) || room_len == 0
        || room_len > 128
        || from_len > 128
        || data_len > MAX_WIRE
    {
        return;
    }
    // The callback provides borrowed memory valid for this invocation.
    let copy_text = |ptr, len| {
        if len == 0 {
            return Some(String::new());
        }
        str::from_utf8(unsafe { slice::from_raw_parts(ptr, len) })
            .ok()
            .map(str::to_owned)
    };
    let (Some(room), Some(from)) = (copy_text(room, room_len), copy_text(from, from_len)) else {
        return;
    };
    let data = if data_len == 0 {
        Vec::new()
    } else {
        unsafe { slice::from_raw_parts(data, data_len) }.to_vec()
    };
    if let Some(events) = EVENTS.get() {
        let _ = events.try_send(Incoming {
            event,
            room,
            from,
            data,
        });
    }
}

impl Node {
    pub fn new(transport: &TransportOverrides) -> Result<Self> {
        let id = encode(random::<18>());
        ensure!(
            mistlib::init_with_config(id.clone(), &serde_json::to_vec(&transport.settings())?),
            "Nostr configuration rejected"
        );
        let (tx, inbox) = mpsc::sync_channel(256);
        ensure!(EVENTS.set(tx).is_ok(), "Node already initialized");
        mistlib::register_event_callback_v2(event);
        Ok(Self { id, inbox })
    }

    pub fn join(&self, room: &str) {
        mistlib::join_room(room.into());
    }

    pub fn leave(&self, room: &str) {
        mistlib::leave_room_id(room.into());
    }

    pub fn neighbors(&self, room: &str) -> HashSet<String> {
        mistlib::get_room_connections()
            .into_iter()
            .find(|(id, _)| id == room)
            .map(|(_, peers)| peers.into_iter().map(|(id, _)| id).collect())
            .unwrap_or_default()
    }

    pub fn send(&self, room: &str, peer: &str, body: WireBody) -> Result<()> {
        ensure!(!peer.is_empty(), "Missing destination peer");
        self.send_bytes(room, peer, &Wire::bytes(body)?)
    }

    // The shared protocol uses an empty peer for its room-wide broadcasts.
    pub fn send_bytes(&self, room: &str, peer: &str, data: &[u8]) -> Result<()> {
        mistlib::try_send_message_in_room(
            room.into(),
            peer.into(),
            data,
            mistlib::DELIVERY_RELIABLE,
        )
        .map_err(|err| anyhow::anyhow!("{err}"))
    }
}

#[cfg(test)]
mod tests {
    use super::TransportOverrides;
    use mistlib::config::{Config, SignalingMode};

    #[test]
    fn cli_uses_nostr_auto() {
        let settings = TransportOverrides::default().settings();
        assert_eq!(settings["signaling"]["mode"], "nostr_auto");

        let mut config = Config::default();
        config.update_from_json(&settings.to_string()).unwrap();
        assert_eq!(config.signaling.mode, SignalingMode::NostrAuto);
    }
}

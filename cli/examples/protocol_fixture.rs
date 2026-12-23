use anyhow::{bail, ensure, Context, Result};
use ed25519_dalek::SigningKey;
use livetail::protocol::{
    decode, did, encode, fingerprint, pair_psk, room, transcript, AttachmentLimits, Channel,
    Ephemeral, Record, Role, Wire, WireBody,
};
use livetail::share_protocol::{RequestKind, ShareKeys};
use serde_json::json;
use std::io::{self, BufRead, Write};
use x25519_dalek::{x25519, X25519_BASEPOINT_BYTES};

const CODE: &str = "0123-4567-89AB-CDEF";
const CLIENT: &str = "fixture-client";
const SERVER: &str = "fixture-server";
const TEST_TIME_MS: u64 = 1_800_000_000_000;

fn main() -> Result<()> {
    match std::env::args().nth(1).as_deref() {
        Some("vectors") => print_vectors(),
        Some("shared") => shared_interop(),
        expected_root => interop(expected_root),
    }
}

fn print_vectors() -> Result<()> {
    let psk = pair_psk(CODE)?;
    let room_id = room(&psk, true);
    let client_private = [0x11; 32];
    let server_private = [0x22; 32];
    let client_public = x25519(client_private, X25519_BASEPOINT_BYTES);
    let server_public = x25519(server_private, X25519_BASEPOINT_BYTES);
    let shared = x25519(client_private, server_public);
    let hash = transcript(&room_id, CLIENT, SERVER, &client_public, &server_public)?;
    let key = SigningKey::from_bytes(&[0x42; 32]);
    let mut channel = Channel::derive(&shared, &psk, hash, Role::Server);
    let proof = channel.proof(&key);
    let sealed = channel.seal(&proof)?;
    let stream = [
        Record::View {
            settings: json!({}),
            stream: "fixture-stream".into(),
            cursor: 3,
            gap: false,
            replay_until: Some(5),
            deferred_from: None,
            replay_window: None,
            requests: true,
            attachments: Some(AttachmentLimits {
                max_bytes: 25 * 1024 * 1024,
                max_files: 10,
            }),
        },
        Record::Events {
            events: vec![],
            cursor: 4,
        },
        Record::ViewUpdate {
            settings: json!({"panels": [{"kind": "latest", "title": "Recent jobs"}]}),
        },
        Record::Events {
            events: vec![],
            cursor: 5,
        },
        Record::ChunkAck {
            id: "u1".into(),
            offset: 11264,
        },
        Record::UploadState {
            id: "u1".into(),
            ok: true,
            offset: Some(12000),
        },
    ]
    .iter()
    .map(|record| channel.seal(record))
    .collect::<Result<Vec<_>>>()?;
    println!(
        "{}",
        serde_json::to_string_pretty(&json!({
            "code": CODE, "timeMs": TEST_TIME_MS,
            "clientId": CLIENT, "serverId": SERVER,
            "clientPrivate": encode(client_private), "clientPublic": encode(client_public),
            "serverPublic": encode(server_public), "shared": encode(shared),
            "psk": encode(psk), "room": room_id, "hash": encode(hash),
            "serverDid": did(&key.verifying_key()), "fingerprint": fingerprint(&key.verifying_key().to_bytes()),
            "proof": proof, "sealed": sealed, "stream": stream, "sas": channel.sas(),
            "pairSecret": encode(channel.pair_secret()), "privateRoom": room(&channel.pair_secret(), false)
        }))?
    );
    Ok(())
}

fn interop(expected_root: Option<&str>) -> Result<()> {
    let key = SigningKey::from_bytes(&[0x42; 32]);
    let psk = pair_psk(CODE)?;
    let room_id = room(&psk, true);
    let mut input = io::stdin().lock().lines();
    let read = |message: Option<io::Result<String>>| -> Result<WireBody> {
        Wire::parse(message.context("Missing message")??.as_bytes())
    };
    let write = |message| -> Result<()> {
        let mut stdout = io::stdout().lock();
        stdout.write_all(&Wire::bytes(message)?)?;
        stdout.write_all(b"\n")?;
        stdout.flush()?;
        Ok(())
    };
    let WireBody::Hello { key: client } = read(input.next())? else {
        bail!("Expected hello")
    };
    let client = decode(&client)?;
    let (ephemeral, public) = Ephemeral::new();
    let hash = transcript(&room_id, CLIENT, SERVER, &client, &public)?;
    let mut channel = ephemeral.agree(client, &psk, hash, Role::Server)?;
    let proof = channel.proof(&key);
    let frame = channel.seal(&proof)?;
    write(WireBody::Response {
        key: encode(public),
        frame,
    })?;
    let WireBody::Finish { frame } = read(input.next())? else {
        bail!("Expected finish")
    };
    let proof = channel.open(frame)?;
    let (_, root) = channel.verify_peer(proof, TEST_TIME_MS)?;
    ensure!(
        root.as_deref() == expected_root,
        "Unexpected verified root: {root:?}"
    );
    let WireBody::Sealed { frame } = read(input.next())? else {
        bail!("Expected approval")
    };
    ensure!(
        matches!(channel.open(frame)?, Record::Approve { allow: true }),
        "Browser approval required"
    );
    write(WireBody::Sealed {
        frame: channel.seal(&Record::Approve { allow: true })?,
    })?;
    write(WireBody::Sealed {
        frame: channel.seal(&Record::Paired {
            expires: 2_000_000_000,
        })?,
    })?;
    let WireBody::Sealed { frame } = read(input.next())? else {
        bail!("Expected stored")
    };
    ensure!(
        matches!(channel.open(frame)?, Record::Stored),
        "Browser did not confirm"
    );
    Ok(())
}

fn shared_interop() -> Result<()> {
    let mut keys = ShareKeys::generate();
    let head = keys.seal(
        SERVER,
        &json!({"t": "head", "stream": "fixture-stream", "head": 4,
        "oldest": 0, "beacon": 1, "revision": 0, "settings": {}}),
    )?;
    println!("{}", json!({"invite": keys.invite(), "head": encode(head)}));
    io::stdout().flush()?;
    let mut packet = String::new();
    io::stdin().read_line(&mut packet)?;
    let request = keys.request(CLIENT, packet.trim_end().as_bytes())?;
    ensure!(
        matches!(request.kind, RequestKind::Join) && request.beacon == 1,
        "Expected a shared join request"
    );
    let response = keys.seal(
        SERVER,
        &json!({"t": "presence", "session": request.session,
        "request": request.seq, "accepted": true}),
    )?;
    println!("{}", encode(response));
    Ok(())
}

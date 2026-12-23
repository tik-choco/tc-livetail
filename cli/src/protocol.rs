use aes_gcm::{
    aead::{Aead, KeyInit, Payload},
    Aes256Gcm, Nonce,
};
use anyhow::{anyhow, ensure, Context, Result};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use ed25519_dalek::{Signature, Signer, SigningKey, VerifyingKey};
use hkdf::Hkdf;
use hmac::{Hmac, Mac};
use rand_core::{OsRng, RngCore};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use x25519_dalek::{EphemeralSecret, PublicKey};
use zeroize::Zeroizing;

const ALPHABET: &[u8] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const BASE58: &[u8] = b"123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
pub const MAX_WIRE: usize = 24_576;
pub const MAX_PLAINTEXT: usize = 16_384;
const VERSION: u8 = 1;
const CONTEXT: &str = "livetail/v1/";

pub fn random<const N: usize>() -> [u8; N] {
    let mut bytes = [0; N];
    OsRng.fill_bytes(&mut bytes);
    bytes
}

pub fn generate_code() -> String {
    random::<16>()
        .chunks(4)
        .map(|chunk| {
            chunk
                .iter()
                .map(|b| ALPHABET[(b & 31) as usize] as char)
                .collect::<String>()
        })
        .collect::<Vec<_>>()
        .join("-")
}

pub fn encode(bytes: impl AsRef<[u8]>) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

pub fn decode<const N: usize>(value: &str) -> Result<[u8; N]> {
    URL_SAFE_NO_PAD
        .decode(value)?
        .try_into()
        .map_err(|_| anyhow!("Invalid binary field length"))
}

fn expand(ikm: &[u8], salt: Option<&[u8]>, label: &str, extra: &[u8]) -> [u8; 32] {
    let mut out = [0; 32];
    let info = [CONTEXT.as_bytes(), label.as_bytes(), b"\0", extra].concat();
    Hkdf::<Sha256>::new(salt, ikm)
        .expand(&info, &mut out)
        .expect("fixed HKDF length");
    out
}

pub fn pair_psk(code: &str) -> Result<[u8; 32]> {
    let normalized: Vec<_> = code
        .bytes()
        .filter(|b| !b.is_ascii_whitespace() && *b != b'-')
        .map(|b| b.to_ascii_uppercase())
        .collect();
    ensure!(
        normalized.len() == 16 && normalized.iter().all(|b| ALPHABET.contains(b)),
        "Invalid pairing code"
    );
    Ok(expand(&normalized, None, "pair psk", &[]))
}

pub fn room(psk: &[u8; 32], pairing: bool) -> String {
    encode(expand(
        psk,
        None,
        if pairing { "pair room" } else { "private room" },
        &[],
    ))
}

pub fn did(key: &VerifyingKey) -> String {
    let mut digits = vec![0u8];
    for byte in [0xed, 1].into_iter().chain(key.to_bytes()) {
        let mut carry = u16::from(byte);
        for digit in &mut digits {
            carry += u16::from(*digit) * 256;
            *digit = (carry % 58) as u8;
            carry /= 58;
        }
        while carry > 0 {
            digits.push((carry % 58) as u8);
            carry /= 58;
        }
    }
    let suffix: String = digits
        .iter()
        .rev()
        .map(|d| BASE58[*d as usize] as char)
        .collect();
    format!("did:key:z{suffix}")
}

pub(crate) fn did_key(did: &str) -> Option<VerifyingKey> {
    let suffix = did.strip_prefix("did:key:z")?;
    if suffix.len() != 47 {
        return None;
    }
    let mut bytes = [0u8; 34];
    for digit in suffix.bytes() {
        let mut carry = BASE58.iter().position(|&value| value == digit)? as u16;
        for byte in bytes.iter_mut().rev() {
            carry += u16::from(*byte) * 58;
            *byte = carry as u8;
            carry >>= 8;
        }
        if carry != 0 {
            return None;
        }
    }
    let [0xed, 1, key @ ..] = bytes else {
        return None;
    };
    VerifyingKey::from_bytes(&key)
        .ok()
        .filter(|key| !key.is_weak())
}

pub fn fingerprint(key: &[u8; 32]) -> String {
    hex::encode(Sha256::digest(key))
}

pub fn valid_peer(peer: &str) -> bool {
    (1..=128).contains(&peer.len())
        && peer
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
}

pub fn transcript(
    room_id: &str,
    client_id: &str,
    server_id: &str,
    client: &[u8; 32],
    server: &[u8; 32],
) -> Result<[u8; 32]> {
    ensure!(
        valid_peer(room_id)
            && valid_peer(client_id)
            && valid_peer(server_id)
            && client_id != server_id,
        "Invalid channel identifiers"
    );
    let mut hash = Sha256::new();
    hash.update(b"livetail/v1/transcript\0");
    for field in [room_id, client_id, server_id] {
        hash.update((field.len() as u16).to_be_bytes());
        hash.update(field.as_bytes());
    }
    hash.update(client);
    hash.update(server);
    Ok(hash.finalize().into())
}

#[derive(Clone, Copy)]
pub enum Role {
    Client,
    Server,
}

impl Role {
    fn label(self) -> &'static str {
        match self {
            Self::Client => "client",
            Self::Server => "server",
        }
    }

    fn peer(self) -> Self {
        match self {
            Self::Client => Self::Server,
            Self::Server => Self::Client,
        }
    }
}

#[derive(Serialize, Deserialize)]
pub struct Proof {
    pub key: String,
    pub sig: String,
    pub mac: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub delegation: Option<serde_json::Value>,
}

#[derive(Serialize, Deserialize)]
pub struct Frame {
    pub seq: u32,
    pub ciphertext: String,
}

#[derive(Serialize, Deserialize)]
pub struct Wire {
    pub v: u8,
    #[serde(flatten)]
    pub body: WireBody,
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "t", rename_all = "snake_case")]
pub enum WireBody {
    Hello { key: String },
    Response { key: String, frame: Frame },
    Finish { frame: Frame },
    Sealed { frame: Frame },
}

impl Wire {
    pub fn parse(bytes: &[u8]) -> Result<WireBody> {
        ensure!(bytes.len() <= MAX_WIRE, "Wire size exceeded");
        let wire: Self = serde_json::from_slice(bytes)?;
        ensure!(wire.v == VERSION, "Unsupported protocol version");
        Ok(wire.body)
    }

    pub fn bytes(body: WireBody) -> Result<Vec<u8>> {
        let bytes = serde_json::to_vec(&Self { v: VERSION, body })?;
        ensure!(bytes.len() <= MAX_WIRE, "Wire size exceeded");
        Ok(bytes)
    }
}

#[derive(Clone, Copy, Serialize, Deserialize)]
pub struct AttachmentLimits {
    pub max_bytes: u64,
    pub max_files: usize,
}

#[derive(Serialize, Deserialize)]
pub struct Attachment {
    pub sha256: String,
    pub name: String,
    #[serde(default, rename = "type")]
    pub mime: String,
    pub size: u64,
}

pub const HISTORY_PENDING: usize = 4;
pub const REPLAY_WINDOW: usize = 8;

#[derive(Serialize, Deserialize)]
pub struct Defer {
    pub field: String,
    pub values: Vec<String>,
}

impl Defer {
    pub fn valid(&self) -> bool {
        valid_history_field(&self.field)
            && (1..=8).contains(&self.values.len())
            && self.values.iter().all(|value| valid_history_value(value))
    }

    pub fn matches(&self, event: &Event) -> bool {
        event
            .data
            .get(&self.field)
            .and_then(Value::as_str)
            .is_some_and(|value| self.values.iter().any(|entry| entry == value))
    }
}

fn valid_history_field(field: &str) -> bool {
    (1..=64).contains(&field.len())
}

fn valid_history_value(value: &str) -> bool {
    (1..=1024).contains(&value.len())
}

#[derive(Serialize, Deserialize)]
pub struct HistoryMatch {
    pub field: String,
    pub value: String,
}

#[derive(Serialize, Deserialize)]
pub struct HistoryRequest {
    pub id: String,
    #[serde(rename = "match")]
    pub query: HistoryMatch,
    pub snapshot: u64,
    pub before: u64,
    pub deferred_value: Option<String>,
}

impl HistoryRequest {
    pub fn valid(&self, defer: &Defer, through: u64) -> bool {
        self.id.len() <= 64
            && valid_peer(&self.id)
            && valid_history_field(&self.query.field)
            && valid_history_value(&self.query.value)
            && self.before <= self.snapshot
            && self.snapshot <= through
            && self
                .deferred_value
                .as_ref()
                .is_none_or(|value| defer.values.contains(value))
    }
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "t", rename_all = "snake_case")]
pub enum Record {
    Approve {
        allow: bool,
    },
    Paired {
        expires: u64,
    },
    Stored,
    Revoke,
    Ping,
    Pong,
    Ready {
        stream: Option<String>,
        cursor: Option<u64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        defer: Option<Defer>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        replay_window: Option<usize>,
    },
    View {
        settings: Value,
        stream: String,
        cursor: u64,
        gap: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        replay_until: Option<u64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        deferred_from: Option<u64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        replay_window: Option<usize>,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        requests: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        attachments: Option<AttachmentLimits>,
    },
    ViewUpdate {
        settings: Value,
    },
    Events {
        cursor: u64,
        events: Vec<Event>,
    },
    Ack {
        cursor: u64,
    },
    History(HistoryRequest),
    HistoryPage {
        id: String,
        next: Option<u64>,
        gap: bool,
        events: Vec<(u64, Event)>,
    },
    Upload {
        id: String,
        sha256: String,
        size: u64,
    },
    UploadState {
        id: String,
        ok: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        offset: Option<u64>,
    },
    Chunk {
        id: String,
        offset: u64,
        data: String,
    },
    ChunkAck {
        id: String,
        offset: u64,
    },
    Request {
        id: String,
        text: String,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        files: Vec<Attachment>,
    },
    RequestResult {
        id: String,
        ok: bool,
    },
    Close {
        reason: String,
    },
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Event {
    pub at: u64,
    pub data: Value,
}

pub struct Ephemeral(EphemeralSecret);

impl Ephemeral {
    pub fn new() -> (Self, [u8; 32]) {
        let key = EphemeralSecret::random_from_rng(OsRng);
        let public = PublicKey::from(&key);
        (Self(key), public.to_bytes())
    }

    pub fn agree(
        self,
        peer: [u8; 32],
        psk: &[u8; 32],
        hash: [u8; 32],
        role: Role,
    ) -> Result<Channel> {
        let dh = self.0.diffie_hellman(&PublicKey::from(peer));
        ensure!(dh.was_contributory(), "Invalid X25519 agreement");
        Ok(Channel::derive(dh.as_bytes(), psk, hash, role))
    }
}

pub struct Channel {
    pub hash: [u8; 32],
    proof_key: Zeroizing<[u8; 32]>,
    sas_key: Zeroizing<[u8; 32]>,
    pair_secret: Zeroizing<[u8; 32]>,
    role: Role,
    send: Aes256Gcm,
    receive: Aes256Gcm,
    tx: u32,
    rx: u32,
}

impl Channel {
    pub fn derive(dh: &[u8; 32], psk: &[u8; 32], hash: [u8; 32], role: Role) -> Self {
        let master = Zeroizing::new(expand(dh, Some(psk), "session", &hash));
        let key = |label: &str| Zeroizing::new(expand(master.as_ref(), None, label, &hash));
        let cipher = |role: Role| {
            Aes256Gcm::new_from_slice(key(role.label()).as_ref()).expect("fixed AES length")
        };
        Self {
            hash,
            proof_key: key("proof"),
            sas_key: key("sas"),
            pair_secret: key("pair secret"),
            role,
            send: cipher(role),
            receive: cipher(role.peer()),
            tx: 0,
            rx: 0,
        }
    }

    fn binding(&self, role: Role, key: &[u8; 32]) -> [u8; 32] {
        Sha256::digest(
            [
                b"livetail/v1/binding\0".as_slice(),
                role.label().as_bytes(),
                b"\0",
                &self.hash,
                key,
            ]
            .concat(),
        )
        .into()
    }

    fn mac(&self, binding: &[u8; 32], sig: &Signature) -> Hmac<Sha256> {
        let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(self.proof_key.as_ref())
            .expect("fixed HMAC length");
        mac.update(binding);
        mac.update(&sig.to_bytes());
        mac
    }

    pub fn proof(&self, local: &SigningKey) -> Proof {
        let key = local.verifying_key().to_bytes();
        let binding = self.binding(self.role, &key);
        let sig = local.sign(&binding);
        Proof {
            key: encode(key),
            sig: encode(sig.to_bytes()),
            mac: encode(self.mac(&binding, &sig).finalize().into_bytes()),
            delegation: None,
        }
    }

    pub fn verify(&self, proof: Proof) -> Result<VerifyingKey> {
        let key = decode(&proof.key)?;
        let sig = Signature::from_bytes(&decode(&proof.sig)?);
        let binding = self.binding(self.role.peer(), &key);
        self.mac(&binding, &sig)
            .verify_slice(&decode::<32>(&proof.mac)?)
            .context("Invalid proof MAC")?;
        let key = VerifyingKey::from_bytes(&key)?;
        key.verify_strict(&binding, &sig)?;
        Ok(key)
    }

    pub fn verify_peer(
        &self,
        mut proof: Proof,
        at_ms: u64,
    ) -> Result<(VerifyingKey, Option<String>)> {
        let delegation = proof.delegation.take();
        let key = self.verify(proof)?;
        let root = delegation.and_then(|value| crate::delegation::root(value, &did(&key), at_ms));
        Ok((key, root))
    }

    pub fn pair_secret(&self) -> [u8; 32] {
        *self.pair_secret
    }

    pub fn sas(&self) -> String {
        format!(
            "{:06}",
            u32::from_be_bytes(self.sas_key[..4].try_into().unwrap()) % 1_000_000
        )
    }

    pub fn seal(&mut self, value: &impl Serialize) -> Result<Frame> {
        let data = serde_json::to_vec(value)?;
        ensure!(data.len() <= MAX_PLAINTEXT, "Frame too large");
        let seq = self.tx;
        let next = seq.checked_add(1).context("Frame counter exhausted")?;
        let nonce = nonce(seq);
        let ciphertext = self
            .send
            .encrypt(
                Nonce::from_slice(&nonce),
                Payload {
                    aad: &self.aad(self.role, seq),
                    msg: &data,
                },
            )
            .map_err(|_| anyhow!("Encryption failed"))?;
        self.tx = next;
        Ok(Frame {
            seq,
            ciphertext: encode(ciphertext),
        })
    }

    pub fn open<T: for<'de> Deserialize<'de>>(&mut self, frame: Frame) -> Result<T> {
        ensure!(frame.seq == self.rx, "Unexpected frame counter");
        let next = self.rx.checked_add(1).context("Frame counter exhausted")?;
        let ciphertext = URL_SAFE_NO_PAD.decode(frame.ciphertext)?;
        ensure!(
            (16..=MAX_PLAINTEXT + 16).contains(&ciphertext.len()),
            "Invalid ciphertext length"
        );
        let nonce = nonce(frame.seq);
        let data = self
            .receive
            .decrypt(
                Nonce::from_slice(&nonce),
                Payload {
                    aad: &self.aad(self.role.peer(), frame.seq),
                    msg: &ciphertext,
                },
            )
            .map_err(|_| anyhow!("Frame authentication failed"))?;
        let value = serde_json::from_slice(&data)?;
        self.rx = next;
        Ok(value)
    }

    fn aad(&self, role: Role, seq: u32) -> [u8; 38] {
        let mut aad = [0; 38];
        aad[..32].copy_from_slice(&self.hash);
        aad[32] = VERSION;
        aad[33] = matches!(role, Role::Server) as u8;
        aad[34..].copy_from_slice(&seq.to_be_bytes());
        aad
    }
}

fn nonce(seq: u32) -> [u8; 12] {
    let mut nonce = [0; 12];
    nonce[8..].copy_from_slice(&seq.to_be_bytes());
    nonce
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// Obviously fake pairing code used only by these tests.
    const DUMMY_PAIR_CODE: &str = "0123-4567-89AB-CDEF";

    fn channels(client_psk: [u8; 32]) -> (Channel, Channel) {
        let (client, c) = Ephemeral::new();
        let (server, s) = Ephemeral::new();
        let psk = pair_psk(DUMMY_PAIR_CODE).unwrap();
        let hash = transcript(&room(&psk, true), "client", "server", &c, &s).unwrap();
        (
            client.agree(s, &client_psk, hash, Role::Client).unwrap(),
            server.agree(c, &psk, hash, Role::Server).unwrap(),
        )
    }

    #[test]
    fn advertises_requests_only_for_enabled_views() {
        for requests in [false, true] {
            let record = Record::View {
                settings: json!({}),
                stream: "stream".into(),
                cursor: 0,
                gap: false,
                replay_until: None,
                deferred_from: None,
                replay_window: None,
                requests,
                attachments: requests.then_some(AttachmentLimits {
                    max_bytes: 42,
                    max_files: 10,
                }),
            };
            let json = serde_json::to_value(record).unwrap();
            assert_eq!(json.get("attachments").is_some(), requests);
            assert_eq!(json.get("requests"), requests.then_some(&Value::Bool(true)));
            assert!(matches!(serde_json::from_value::<Record>(json).unwrap(),
                Record::View { requests: enabled, .. } if enabled == requests));
        }
    }

    #[test]
    fn accepts_full_chunks_and_request_files_with_optional_mime() {
        let (mut client, mut server) = channels(pair_psk(DUMMY_PAIR_CODE).unwrap());
        let data = encode([255; 11_264]);
        let chunk = json!({"t":"chunk","id":"a".repeat(64),"offset":u64::MAX,"data":data});
        let frame = client.seal(&chunk).unwrap();
        let wire = Wire::bytes(WireBody::Sealed { frame }).unwrap();
        let WireBody::Sealed { frame } = Wire::parse(&wire).unwrap() else {
            panic!("Expected sealed chunk");
        };
        assert!(
            matches!(server.open(frame).unwrap(), Record::Chunk { data: received, .. } if received == data)
        );
        let request = json!({"t":"request","id":"r","text":"hello","files":[
            {"name":"a.txt","size":1,"sha256":"0".repeat(64),"type":"text/plain"},
            {"name":"b","size":0,"sha256":"a".repeat(64)}
        ]});
        let frame = client.seal(&request).unwrap();
        assert!(
            matches!(server.open(frame).unwrap(), Record::Request { files, .. }
            if files.len() == 2 && files[0].mime == "text/plain" && files[1].mime.is_empty())
        );
    }

    #[test]
    fn seals_request_records_within_the_existing_plaintext_cap() {
        let (mut client, mut server) = channels(pair_psk(DUMMY_PAIR_CODE).unwrap());
        let request = |text| json!({"t": "request", "id": "r1", "text": text});
        assert!(client.seal(&request("\u{0001}".repeat(4000))).is_err());
        let text = "😀".repeat(4000);
        let frame = client.seal(&request(text.clone())).unwrap();
        assert!(
            matches!(server.open(frame).unwrap(), Record::Request { id, text: received, files }
            if id == "r1" && received == text && files.is_empty())
        );
    }

    #[test]
    fn authenticates_both_signers_and_derives_same_pair() {
        let (mut client, mut server) = channels(pair_psk(DUMMY_PAIR_CODE).unwrap());
        let left = SigningKey::generate(&mut OsRng);
        let right = SigningKey::generate(&mut OsRng);
        let proof = client.proof(&left);
        let proof = server.open(client.seal(&proof).unwrap()).unwrap();
        assert_eq!(server.verify(proof).unwrap(), left.verifying_key());
        let proof = server.proof(&right);
        let proof = client.open(server.seal(&proof).unwrap()).unwrap();
        assert_eq!(client.verify(proof).unwrap(), right.verifying_key());
        assert_eq!(client.sas(), server.sas());
        assert_eq!(client.pair_secret(), server.pair_secret());
    }

    #[test]
    fn wrong_code_fails() {
        let (mut client, mut server) = channels(pair_psk("1123-4567-89AB-CDEF").unwrap());
        let proof = client.proof(&SigningKey::generate(&mut OsRng));
        assert!(server.open::<Proof>(client.seal(&proof).unwrap()).is_err());
        assert!(server.verify(proof).is_err());
    }

    #[test]
    fn rejects_tampering_replay_and_reordering() {
        let (mut client, mut server) = channels(pair_psk(DUMMY_PAIR_CODE).unwrap());
        let first = client.seal(&json!({"result":"ok"})).unwrap();
        let next = client.seal(&json!({"result":"later"})).unwrap();
        assert!(server
            .open::<Value>(Frame {
                seq: next.seq,
                ciphertext: next.ciphertext.clone()
            })
            .is_err());
        let mut bytes = URL_SAFE_NO_PAD.decode(&first.ciphertext).unwrap();
        bytes[0] ^= 1;
        assert!(server
            .open::<Value>(Frame {
                seq: first.seq,
                ciphertext: encode(bytes)
            })
            .is_err());
        assert_eq!(
            server
                .open::<Value>(Frame {
                    seq: first.seq,
                    ciphertext: first.ciphertext.clone()
                })
                .unwrap(),
            json!({"result":"ok"})
        );
        assert!(server.open::<Value>(first).is_err());
        assert_eq!(
            server.open::<Value>(next).unwrap(),
            json!({"result":"later"})
        );
    }
}

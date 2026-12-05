use crate::protocol::{decode, encode, random, valid_peer, MAX_PLAINTEXT, MAX_WIRE};
use aes_gcm::{
    aead::{Aead, KeyInit, Payload},
    Aes256Gcm, Nonce,
};
use anyhow::{anyhow, ensure, Result};
#[cfg(test)]
use ed25519_dalek::Signature;
use ed25519_dalek::{Signer, SigningKey};
use hkdf::Hkdf;
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use zeroize::Zeroizing;

const VERSION: u8 = 2;
const MAX_REQUEST: usize = 1024;
const DASHBOARD: &str = "https://tik-choco.github.io/tc-livetail/";

fn binding(kind: &str, room: &str, from: &str) -> Vec<u8> {
    format!("livetail/share/v2/{kind}\0{room}\0{from}\0").into_bytes()
}

#[derive(Serialize, Deserialize)]
struct HostWire {
    v: u8,
    t: String,
    nonce: String,
    ciphertext: String,
    sig: String,
}

#[derive(Deserialize)]
struct RequestWire {
    v: u8,
    t: String,
    body: String,
    mac: String,
}

#[derive(Deserialize)]
pub struct Request {
    pub session: String,
    pub seq: u64,
    pub beacon: u64,
    #[serde(flatten)]
    pub kind: RequestKind,
}

#[derive(Deserialize)]
#[serde(tag = "t", rename_all = "snake_case")]
pub enum RequestKind {
    Join,
    History {
        stream: String,
        after: u64,
        through: u64,
        #[serde(default)]
        cutoff: Option<u64>,
    },
    Snapshot,
}

pub struct ShareKeys {
    room: String,
    key: Zeroizing<[u8; 32]>,
    mac: Hmac<Sha256>,
    signing: SigningKey,
    nonce: u64,
}

impl ShareKeys {
    pub fn generate() -> Self {
        let key = Zeroizing::new(random());
        let room = encode(random::<32>());
        let mut mac_key = Zeroizing::new([0; 32]);
        Hkdf::<Sha256>::new(None, key.as_ref())
            .expand(b"livetail/share/v2/request", mac_key.as_mut())
            .expect("fixed HKDF length");
        Self {
            room,
            key,
            mac: <Hmac<Sha256> as Mac>::new_from_slice(mac_key.as_ref()).expect("HMAC key"),
            signing: SigningKey::from_bytes(&Zeroizing::new(random())),
            nonce: 0,
        }
    }

    pub fn room(&self) -> &str {
        &self.room
    }

    pub fn invite(&self) -> String {
        format!(
            "{DASHBOARD}#share=2.{}.{}.{}",
            self.room,
            encode(self.key.as_ref()),
            encode(self.signing.verifying_key().to_bytes())
        )
    }

    pub fn seal(&mut self, from: &str, value: &impl Serialize) -> Result<Vec<u8>> {
        ensure!(valid_peer(from), "Invalid host ID");
        let plaintext = serde_json::to_vec(value)?;
        ensure!(
            plaintext.len() <= MAX_PLAINTEXT,
            "Shared frame exceeds limit"
        );
        let mut nonce = [0; 12];
        nonce[4..].copy_from_slice(&self.nonce.to_be_bytes());
        self.nonce = self
            .nonce
            .checked_add(1)
            .ok_or_else(|| anyhow!("Shared nonce exhausted"))?;
        let mut aad = binding("host", &self.room, from);
        let ciphertext = Aes256Gcm::new_from_slice(self.key.as_ref())
            .expect("AES-256 key")
            .encrypt(
                Nonce::from_slice(&nonce),
                Payload {
                    msg: &plaintext,
                    aad: &aad,
                },
            )
            .map_err(|_| anyhow!("Could not encrypt shared frame"))?;
        aad.extend_from_slice(&nonce);
        aad.extend_from_slice(&ciphertext);
        let data = serde_json::to_vec(&HostWire {
            v: VERSION,
            t: "share_host".into(),
            nonce: encode(nonce),
            ciphertext: encode(ciphertext),
            sig: encode(self.signing.sign(&aad).to_bytes()),
        })?;
        ensure!(data.len() <= MAX_WIRE, "Shared wire frame exceeds limit");
        Ok(data)
    }

    pub fn request(&self, from: &str, data: &[u8]) -> Result<Request> {
        ensure!(
            data.len() <= MAX_REQUEST && valid_peer(from),
            "Invalid shared request"
        );
        let wire: RequestWire = serde_json::from_slice(data)?;
        ensure!(
            wire.v == VERSION && wire.t == "share_request",
            "Invalid shared request type"
        );
        let mut mac = self.mac.clone();
        mac.update(&binding("request", &self.room, from));
        mac.update(wire.body.as_bytes());
        mac.verify_slice(&decode::<32>(&wire.mac)?)?;
        let request: Request = serde_json::from_str(&wire.body)?;
        decode::<16>(&request.session)?;
        ensure!(request.seq < (1u64 << 53), "Invalid request sequence");
        Ok(request)
    }

    #[cfg(test)]
    pub(crate) fn open(&self, from: &str, data: &[u8]) -> Result<serde_json::Value> {
        use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
        let wire: HostWire = serde_json::from_slice(data)?;
        ensure!(
            wire.v == VERSION && wire.t == "share_host",
            "Invalid shared host frame"
        );
        let nonce = decode::<12>(&wire.nonce)?;
        let ciphertext = URL_SAFE_NO_PAD.decode(wire.ciphertext)?;
        let aad = binding("host", &self.room, from);
        let signed = [&aad[..], &nonce, &ciphertext].concat();
        self.signing
            .verifying_key()
            .verify_strict(&signed, &Signature::from_bytes(&decode(&wire.sig)?))?;
        let plaintext = Aes256Gcm::new_from_slice(self.key.as_ref())
            .unwrap()
            .decrypt(
                Nonce::from_slice(&nonce),
                Payload {
                    msg: &ciphertext,
                    aad: &aad,
                },
            )
            .map_err(|_| anyhow!("Invalid shared ciphertext"))?;
        Ok(serde_json::from_slice(&plaintext)?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::collections::HashSet;

    #[test]
    fn signs_shared_frames_and_rejects_tampering() {
        let mut keys = ShareKeys::generate();
        let value = json!({"t": "head", "head": 8});
        let bytes = keys.seal("host", &value).unwrap();
        assert_eq!(keys.open("host", &bytes).unwrap(), value);
        assert!(keys.open("other", &bytes).is_err());
        let mut wire: HostWire = serde_json::from_slice(&bytes).unwrap();
        wire.ciphertext.replace_range(
            ..1,
            if wire.ciphertext.starts_with('A') {
                "B"
            } else {
                "A"
            },
        );
        assert!(keys
            .open("host", &serde_json::to_vec(&wire).unwrap())
            .is_err());
    }

    #[test]
    fn nonce_is_unique_for_a_key_and_rotation_rejects_old_frames_and_requests() {
        let mut keys = ShareKeys::generate();
        let mut nonces = HashSet::new();
        for _ in 0..128 {
            let wire: HostWire =
                serde_json::from_slice(&keys.seal("host", &json!({})).unwrap()).unwrap();
            assert!(nonces.insert(wire.nonce));
        }
        let frame = keys.seal("host", &json!({})).unwrap();
        let body =
            json!({"t": "join", "session": encode([1; 16]), "seq": 1, "beacon": 1}).to_string();
        let mut mac = keys.mac.clone();
        mac.update(&binding("request", &keys.room, "viewer"));
        mac.update(body.as_bytes());
        let wire = serde_json::to_vec(&json!({"v": 2, "t": "share_request", "body": body, "mac": encode(mac.finalize().into_bytes())})).unwrap();
        assert!(keys.request("viewer", &wire).is_ok());
        assert!(keys.request("other", &wire).is_err());

        let mut rotated = ShareKeys::generate();
        assert_ne!(keys.room, rotated.room);
        assert_ne!(keys.key.as_ref(), rotated.key.as_ref());
        assert!(rotated.request("viewer", &wire).is_err());
        assert!(rotated.open("host", &frame).is_err());
        assert!(keys
            .open("host", &rotated.seal("host", &json!({})).unwrap())
            .is_err());
    }
}

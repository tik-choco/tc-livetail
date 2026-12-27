use crate::protocol::{did, random};
use anyhow::{ensure, Context, Result};
use ed25519_dalek::SigningKey;
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    env,
    fs::{self, DirBuilder, File, OpenOptions},
    io::{ErrorKind, Read, Write},
    os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use zeroize::Zeroizing;

pub const MAX_PEERS: usize = 32;

#[derive(Clone, Deserialize, Serialize)]
pub struct Peer {
    pub secret: [u8; 32],
    pub expires: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub root: Option<String>,
    /// The key exchange suite this pair has used. Handshakes without it are refused.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub suite: Option<String>,
}

#[derive(Default, Deserialize, Serialize)]
pub struct Peers(BTreeMap<String, Peer>);

impl Peers {
    pub fn load(dir: &Path) -> Result<Self> {
        match read_private(&dir.join("peers.json"), 65_536) {
            Ok(data) => Ok(serde_json::from_slice(data.as_ref()).context("Invalid peer registry")?),
            Err(err) if missing(&err) => Ok(Self::default()),
            Err(err) => Err(err),
        }
    }

    pub fn allowed(&self, did: &str, at: u64) -> Option<&Peer> {
        self.0.get(did).filter(|peer| at < peer.expires)
    }

    pub fn iter(&self) -> impl Iterator<Item = (&String, &Peer)> {
        self.0.iter()
    }

    pub fn insert(&mut self, dir: &Path, id: String, peer: Peer) -> Result<Option<Peer>> {
        let mut next = self.0.clone();
        next.retain(|_, peer| now() < peer.expires);
        let old = next.insert(id, peer);
        ensure!(next.len() <= MAX_PEERS, "Peer limit reached");
        self.replace(dir, next)?;
        Ok(old)
    }

    /// Records the suite of an authenticated connection. An existing suite never changes.
    pub fn pin_suite(&mut self, dir: &Path, id: &str, suite: &str) -> Result<()> {
        let mut next = self.0.clone();
        let peer = next.get_mut(id).context("Unknown peer")?;
        if let Some(saved) = &peer.suite {
            ensure!(saved == suite, "Key exchange downgrade");
            return Ok(());
        }
        peer.suite = Some(suite.into());
        self.replace(dir, next)
    }

    pub fn revoke(&mut self, dir: &Path, id: &str) -> Result<Option<Peer>> {
        if !self.0.contains_key(id) {
            return Ok(None);
        }
        let mut next = self.0.clone();
        let old = next.remove(id);
        self.replace(dir, next)?;
        Ok(old)
    }

    pub fn rollback_pair(
        &mut self,
        dir: &Path,
        id: &str,
        secret: &[u8; 32],
        previous: Option<Peer>,
    ) -> Result<Option<&Peer>> {
        // A revocation during confirmation must also discard the previous pair.
        if self.0.get(id).is_none_or(|peer| &peer.secret != secret) {
            return Ok(None);
        }
        let mut next = self.0.clone();
        if let Some(previous) = previous {
            next.insert(id.to_owned(), previous);
        } else {
            next.remove(id);
        }
        self.replace(dir, next)?;
        Ok(self.0.get(id))
    }

    fn replace(&mut self, dir: &Path, next: BTreeMap<String, Peer>) -> Result<()> {
        save_private(
            &dir.join("peers.json"),
            &Zeroizing::new(serde_json::to_vec(&next)?),
        )?;
        self.0 = next;
        Ok(())
    }
}

pub fn config_dir() -> Result<PathBuf> {
    let root = env::var_os("XDG_CONFIG_HOME")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .or_else(|| env::var_os("HOME").map(|home| PathBuf::from(home).join(".config")))
        .context("Set XDG_CONFIG_HOME or HOME")?;
    let dir = root.join("livetail");
    DirBuilder::new().mode(0o700).recursive(true).create(&dir)?;
    let meta = fs::symlink_metadata(&dir)?;
    ensure!(
        meta.is_dir() && meta.permissions().mode() & 0o077 == 0,
        "The configuration directory must be private (0700)"
    );
    Ok(dir)
}

pub fn lock(dir: &Path) -> Result<File> {
    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .open(dir.join("serve.lock"))?;
    file.try_lock()
        .context("The configuration is in use by another process")?;
    Ok(file)
}

pub fn identity(dir: &Path) -> Result<SigningKey> {
    let path = dir.join("identity.key");
    match read_private(&path, 32) {
        Ok(value) => Ok(SigningKey::from_bytes(
            value
                .as_slice()
                .try_into()
                .context("Invalid identity key length")?,
        )),
        Err(err) if missing(&err) => {
            let secret = Zeroizing::new(random::<32>());
            save_private(&path, secret.as_ref())?;
            Ok(SigningKey::from_bytes(&secret))
        }
        Err(err) => Err(err),
    }
}

fn missing(err: &anyhow::Error) -> bool {
    err.downcast_ref::<std::io::Error>()
        .is_some_and(|err| err.kind() == ErrorKind::NotFound)
}

fn read_private(path: &Path, maximum: u64) -> Result<Zeroizing<Vec<u8>>> {
    let meta = fs::symlink_metadata(path)?;
    ensure!(
        meta.is_file() && meta.permissions().mode() & 0o777 == 0o600,
        "Private state files must have mode 0600"
    );
    let mut bytes = Zeroizing::new(Vec::new());
    File::open(path)?
        .take(maximum + 1)
        .read_to_end(&mut bytes)?;
    ensure!(
        bytes.len() as u64 <= maximum,
        "Private state file exceeded size limit"
    );
    Ok(bytes)
}

fn save_private(path: &Path, bytes: &[u8]) -> Result<()> {
    let dir = path.parent().context("Missing state directory")?;
    let mut file = tempfile::NamedTempFile::new_in(dir)?;
    file.as_file()
        .set_permissions(fs::Permissions::from_mode(0o600))?;
    file.write_all(bytes)?;
    file.as_file().sync_all()?;
    file.persist(path)?;
    Ok(())
}

pub fn now() -> u64 {
    now_millis() / 1_000
}

pub fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

pub fn list(dir: &Path) -> Result<()> {
    let peers = Peers::load(dir)?;
    for (id, peer) in peers.iter() {
        let status = if peers.allowed(id, now()).is_some() {
            "active"
        } else {
            "expired"
        };
        let root = peer.root.as_deref().unwrap_or("-");
        println!(
            "{id}\t{status}\texpires={} (Unix seconds)\troot={root}",
            peer.expires
        );
    }
    Ok(())
}

pub fn announce(key: &SigningKey) {
    eprintln!("Livetail ready as {}", did(&key.verifying_key()));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_expired_and_revoked_peers() {
        let dir = tempfile::tempdir().unwrap();
        let mut peers = Peers::default();
        let expires = now() + 1_000;
        peers
            .insert(
                dir.path(),
                "did:test".into(),
                Peer {
                    secret: [3; 32],
                    expires,
                    root: None,
                    suite: None,
                },
            )
            .unwrap();
        assert!(peers.allowed("did:test", expires - 1).is_some());
        assert!(peers.allowed("did:test", expires).is_none());
        peers.revoke(dir.path(), "did:test").unwrap();
        assert!(Peers::load(dir.path())
            .unwrap()
            .allowed("did:test", expires - 1)
            .is_none());
    }

    #[test]
    fn pins_the_suite_once_without_changing_the_pair() {
        let dir = tempfile::tempdir().unwrap();
        let original = serde_json::json!({
            "did:test": { "secret": vec![3; 32], "expires": 2_000_000_000u64 }
        });
        save_private(
            &dir.path().join("peers.json"),
            original.to_string().as_bytes(),
        )
        .unwrap();
        let mut peers = Peers::load(dir.path()).unwrap();
        peers.pin_suite(dir.path(), "did:test", "new").unwrap();
        peers.pin_suite(dir.path(), "did:test", "new").unwrap();
        assert!(peers.pin_suite(dir.path(), "did:test", "other").is_err());
        assert!(peers.pin_suite(dir.path(), "did:other", "new").is_err());
        let mut expected = original;
        expected["did:test"]["suite"] = "new".into();
        let saved = Peers::load(dir.path()).unwrap();
        assert_eq!(serde_json::to_value(saved).unwrap(), expected);
    }

    #[test]
    fn loads_peer_registry_without_root_metadata() {
        let original = serde_json::json!({
            "did:test": { "secret": vec![3; 32], "expires": 2_000_000_000u64 }
        });
        let peers: Peers = serde_json::from_value(original.clone()).unwrap();
        assert!(peers.allowed("did:test", 1).unwrap().root.is_none());
        assert_eq!(serde_json::to_value(peers).unwrap(), original);
    }
}

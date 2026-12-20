use anyhow::{bail, ensure, Context, Result};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use std::{
    fs,
    io::{self, BufRead, BufReader, Read, Write},
    os::unix::{
        fs::PermissionsExt,
        net::{UnixListener, UnixStream},
    },
    path::Path,
    sync::{
        mpsc::{self, Receiver, SyncSender},
        Arc,
    },
    thread,
    time::Duration,
};

#[derive(Deserialize, Serialize)]
#[serde(tag = "t", rename_all = "snake_case")]
enum Request {
    Pair,
    RotateShare,
    Revoke { did: String },
    Approve { allow: bool },
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "t", rename_all = "snake_case")]
pub enum Reply {
    Code {
        code: String,
        seconds: u64,
    },
    Verify {
        did: String,
        #[serde(default)]
        root: Option<String>,
        #[serde(default)]
        trusted_root: bool,
        fingerprint: String,
        local_fingerprint: String,
        sas: String,
    },
    Done {
        message: String,
    },
    Error {
        message: String,
    },
}

pub enum Command {
    RotateShare {
        reply: SyncSender<Reply>,
    },
    Pair {
        reply: SyncSender<Reply>,
        approval: Receiver<bool>,
    },
    Revoke {
        did: String,
        reply: SyncSender<Reply>,
    },
}

pub fn listen(dir: &Path) -> Result<Receiver<Command>> {
    let path = dir.join("serve.sock");
    match fs::remove_file(&path) {
        Ok(()) => {}
        Err(err) if err.kind() == io::ErrorKind::NotFound => {}
        Err(err) => return Err(err.into()),
    }
    let socket = UnixListener::bind(&path).context("Could not bind the local control socket")?;
    fs::set_permissions(&path, fs::Permissions::from_mode(0o600))?;
    let (tx, rx) = mpsc::sync_channel(16);
    thread::spawn(move || {
        let limit = Arc::new(());
        for stream in socket.incoming().flatten() {
            if Arc::strong_count(&limit) > 8 {
                continue;
            }
            let (tx, slot) = (tx.clone(), limit.clone());
            thread::spawn(move || {
                let _slot = slot;
                let _ = handle(stream, tx);
            });
        }
    });
    Ok(rx)
}

fn handle(mut socket: UnixStream, commands: SyncSender<Command>) -> Result<()> {
    socket.set_read_timeout(Some(Duration::from_secs(3)))?;
    socket.set_write_timeout(Some(Duration::from_secs(3)))?;
    let mut input = BufReader::new(socket.try_clone()?);
    let first = read::<Request>(&mut input)?;
    let (reply, responses) = mpsc::sync_channel(4);
    let (decision, approval) = mpsc::sync_channel(1);
    let command = match first {
        Request::RotateShare => Command::RotateShare { reply },
        Request::Pair => Command::Pair { reply, approval },
        Request::Revoke { did } => Command::Revoke { did, reply },
        Request::Approve { .. } => bail!("Expected an initial request"),
    };
    commands
        .try_send(command)
        .map_err(|_| anyhow::anyhow!("The service is busy"))?;
    while let Ok(response) = responses.recv_timeout(Duration::from_secs(130)) {
        write(&mut socket, &response)?;
        match response {
            Reply::Verify { .. } => {
                socket.set_read_timeout(Some(Duration::from_secs(120)))?;
                let allow = matches!(
                    read::<Request>(&mut input),
                    Ok(Request::Approve { allow: true })
                );
                decision.try_send(allow)?;
            }
            Reply::Done { .. } | Reply::Error { .. } => return Ok(()),
            Reply::Code { .. } => {}
        }
    }
    Ok(())
}

fn read<T: DeserializeOwned>(input: &mut BufReader<UnixStream>) -> Result<T> {
    let mut line = String::new();
    input.take(4097).read_line(&mut line)?;
    ensure!(
        line.ends_with('\n') && line.len() <= 4096,
        "Invalid local message"
    );
    Ok(serde_json::from_str(&line)?)
}

fn write<T: Serialize>(socket: &mut UnixStream, message: &T) -> Result<()> {
    serde_json::to_writer(&mut *socket, message)?;
    socket.write_all(b"\n")?;
    Ok(())
}

pub fn pair(dir: &Path) -> Result<()> {
    let mut socket =
        UnixStream::connect(dir.join("serve.sock")).context("Start livetail serve first")?;
    socket.set_read_timeout(Some(Duration::from_secs(130)))?;
    let mut input = BufReader::new(socket.try_clone()?);
    write(&mut socket, &Request::Pair)?;
    loop {
        match read(&mut input).context("Pairing session ended")? {
            Reply::Code { code, seconds } => {
                println!("Pairing code: {code} (valid for {seconds} seconds)");
                io::stdout().flush()?;
            }
            Reply::Verify {
                did,
                root,
                trusted_root,
                fingerprint,
                local_fingerprint,
                sas,
            } => {
                println!("Browser DID (leaf): {did}");
                if let Some(root) = root {
                    println!("Root DID: {root}");
                    if trusted_root {
                        println!("Device from a trusted root");
                    }
                }
                println!("Browser fingerprint: {fingerprint}\nHost fingerprint: {local_fingerprint}\nConfirmation: {sas}");
                print!("Approve this browser? [y/N] ");
                io::stdout().flush()?;
                let mut line = String::new();
                io::stdin().read_line(&mut line)?;
                write(
                    &mut socket,
                    &Request::Approve {
                        allow: matches!(line.trim(), "y" | "Y"),
                    },
                )?;
            }
            Reply::Done { message } => {
                println!("{message}");
                return Ok(());
            }
            Reply::Error { message } => bail!("{message}"),
        }
    }
}

pub fn revoke_online(dir: &Path, did: &str) -> Result<Option<String>> {
    let mut socket = match UnixStream::connect(dir.join("serve.sock")) {
        Ok(socket) => socket,
        Err(err)
            if matches!(
                err.kind(),
                io::ErrorKind::ConnectionRefused | io::ErrorKind::NotFound
            ) =>
        {
            return Ok(None)
        }
        Err(err) => return Err(err.into()),
    };
    socket.set_read_timeout(Some(Duration::from_secs(5)))?;
    write(&mut socket, &Request::Revoke { did: did.into() })?;
    match read(&mut BufReader::new(socket))? {
        Reply::Done { message } => Ok(Some(message)),
        Reply::Error { message } => bail!("{message}"),
        _ => bail!("Unexpected service response"),
    }
}

pub fn rotate(dir: &Path) -> Result<String> {
    let mut socket = UnixStream::connect(dir.join("serve.sock"))
        .context("Start livetail serve --share first")?;
    socket.set_read_timeout(Some(Duration::from_secs(5)))?;
    write(&mut socket, &Request::RotateShare)?;
    match read(&mut BufReader::new(socket))? {
        Reply::Done { message } => Ok(message),
        Reply::Error { message } => bail!("{message}"),
        _ => bail!("Unexpected service response"),
    }
}

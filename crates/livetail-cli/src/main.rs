mod ipc;
mod net;
mod service;

use anyhow::{bail, ensure, Context, Result};
use livetail::{
    config::Config,
    state,
    tail::{Filter, Tail},
};
use std::{collections::HashSet, env, ffi::OsString, path::PathBuf};

// The executable owns the transport and local control socket.
use livetail::{config, protocol, tail};

const USAGE: &str = "Usage: livetail serve --file <path.jsonl> [--fields type,id,...] [--max-string-chars N]\n       livetail pair\n       livetail peers list\n       livetail peers revoke <did>";

fn main() -> Result<()> {
    let mut args = env::args_os().skip(1);
    match args.next().as_deref().and_then(|value| value.to_str()) {
        None | Some("--help" | "-h") => println!("{USAGE}"),
        Some("serve") => {
            let dir = state::config_dir()?;
            let config = Config::load(&dir)?;
            let tail = parse_tail(args, &config)?;
            service::run(&dir, config, tail)?;
        }
        Some("pair") => {
            ensure!(args.next().is_none(), "{USAGE}");
            ipc::pair(&state::config_dir()?)?;
        }
        Some("peers") => match args.next().as_deref().and_then(|value| value.to_str()) {
            Some("list") if args.next().is_none() => state::list(&state::config_dir()?)?,
            Some("revoke") => {
                let did = args
                    .next()
                    .and_then(|arg| arg.into_string().ok())
                    .context("Provide a DID")?;
                ensure!(
                    args.next().is_none() && did.starts_with("did:key:z") && did.len() <= 128,
                    "Provide an Ed25519 did:key"
                );
                let dir = state::config_dir()?;
                if let Some(reply) = ipc::revoke_online(&dir, &did)? {
                    println!("{reply}");
                } else {
                    let _lock = state::lock(&dir)?;
                    ensure!(
                        state::Peers::load(&dir)?.revoke(&dir, &did)?.is_some(),
                        "DID not found"
                    );
                    println!("Revoked {did}");
                }
            }
            _ => bail!("{USAGE}"),
        },
        _ => bail!("{USAGE}"),
    }
    Ok(())
}

fn parse_tail(mut args: impl Iterator<Item = OsString>, config: &Config) -> Result<Tail> {
    let mut file = None;
    let mut fields = None;
    let mut string_chars = None;
    while let Some(arg) = args.next() {
        let value = args.next().context(USAGE)?;
        match arg.to_str() {
            Some("--file") if file.is_none() => file = Some(PathBuf::from(value)),
            Some("--fields") if fields.is_none() => {
                let value = value.to_str().context("Invalid field list")?;
                let allowed: HashSet<_> =
                    value.split(',').map(str::trim).map(str::to_owned).collect();
                ensure!(
                    !allowed.contains(""),
                    "Provide a comma-separated field list"
                );
                fields = Some(allowed);
            }
            Some("--max-string-chars") if string_chars.is_none() => {
                let count: usize = value.to_str().context("Invalid character count")?.parse()?;
                ensure!(
                    (1..=8192).contains(&count),
                    "Character count must be in 1..=8192"
                );
                string_chars = Some(count);
            }
            _ => bail!("{USAGE}"),
        }
    }
    Tail::new(
        file.context(USAGE)?,
        Filter {
            fields,
            string_chars: string_chars.unwrap_or(config.string_chars),
            timestamp_field: config.timestamp_field.clone(),
        },
        config.history_hours,
    )
}

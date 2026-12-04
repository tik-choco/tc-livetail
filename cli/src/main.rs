mod ipc;
mod net;
mod service;

// The executable owns the transport and local control socket.
use anyhow::{ensure, Result};
use clap::{CommandFactory, Parser, Subcommand};
use livetail::{
    config::{self, Config},
    protocol, state,
    tail::{self, Filter, Tails},
};
use std::{collections::HashSet, path::PathBuf};

#[derive(Parser)]
#[command(
    name = "livetail",
    about = "Stream local JSONL logs to paired browsers"
)]
struct Cli {
    #[command(subcommand)]
    command: Option<Command>,
}

#[derive(Subcommand)]
enum Command {
    /// Follow JSONL files and serve paired browsers.
    Serve {
        /// JSONL file to follow. Repeat for multiple sources.
        #[arg(long, required = true, allow_hyphen_values = true)]
        file: Vec<PathBuf>,
        /// Comma-separated fields to forward.
        #[arg(long, allow_hyphen_values = true)]
        fields: Option<String>,
        /// Maximum characters in each forwarded string (1 to 8192).
        #[arg(long, value_parser = clap::value_parser!(u16).range(1..=8192))]
        max_string_chars: Option<u16>,
    },
    /// Show a code and approve a browser.
    Pair,
    /// Manage paired browsers.
    Peers {
        #[command(subcommand)]
        command: PeerCommand,
    },
}

#[derive(Subcommand)]
enum PeerCommand {
    /// List paired browsers.
    List,
    /// Revoke a paired browser by DID.
    Revoke { did: String },
}

fn main() -> Result<()> {
    match Cli::parse().command {
        None => {
            Cli::command().print_help()?;
            println!();
        }
        Some(Command::Serve {
            file,
            fields,
            max_string_chars,
        }) => {
            let dir = state::config_dir()?;
            let config = Config::load(&dir)?;
            let fields = fields
                .map(|fields| -> Result<_> {
                    let allowed: HashSet<_> = fields
                        .split(',')
                        .map(str::trim)
                        .map(str::to_owned)
                        .collect();
                    ensure!(
                        !allowed.contains(""),
                        "Provide a comma-separated field list"
                    );
                    Ok(allowed)
                })
                .transpose()?;
            let tails = Tails::new(
                file,
                Filter {
                    fields,
                    string_chars: max_string_chars.map_or(config.string_chars, usize::from),
                    timestamp_field: config.timestamp_field.clone(),
                },
                config.history_hours,
            )?;
            service::run(&dir, config, tails)?;
        }
        Some(Command::Pair) => ipc::pair(&state::config_dir()?)?,
        Some(Command::Peers {
            command: PeerCommand::List,
        }) => state::list(&state::config_dir()?)?,
        Some(Command::Peers {
            command: PeerCommand::Revoke { did },
        }) => {
            ensure!(
                did.starts_with("did:key:z") && did.len() <= 128,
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
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_existing_commands_and_serve_options() {
        let cli = Cli::try_parse_from([
            "livetail",
            "serve",
            "--file",
            "-events.jsonl",
            "--file",
            "changes.jsonl",
            "--fields",
            "type,id",
            "--max-string-chars",
            "8192",
        ])
        .unwrap();
        let Some(Command::Serve {
            file,
            fields,
            max_string_chars,
        }) = cli.command
        else {
            panic!("expected serve");
        };
        assert_eq!(
            file,
            [
                PathBuf::from("-events.jsonl"),
                PathBuf::from("changes.jsonl")
            ]
        );
        assert_eq!(fields.as_deref(), Some("type,id"));
        assert_eq!(max_string_chars, Some(8192));
        assert!(Cli::try_parse_from(["livetail", "pair"]).is_ok());
        assert!(Cli::try_parse_from(["livetail", "peers", "list"]).is_ok());
        assert!(Cli::try_parse_from(["livetail", "peers", "revoke", "did:key:zExample"]).is_ok());
        assert!(Cli::try_parse_from(["livetail", "serve"]).is_err());
        assert!(Cli::try_parse_from([
            "livetail",
            "serve",
            "--file",
            "events.jsonl",
            "--max-string-chars",
            "8193",
        ])
        .is_err());
    }
}

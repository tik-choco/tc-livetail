mod attachments;
mod inbox;
mod ipc;
mod net;
mod service;
mod share;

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
#[command(name = "livetail", about = "Stream local JSONL logs to browsers")]
struct Cli {
    #[command(subcommand)]
    command: Option<Command>,
}

#[derive(Subcommand)]
enum Command {
    /// Follow JSONL files and serve paired or shared browsers.
    Serve {
        /// JSONL file to follow. Repeat for multiple sources.
        #[arg(long, required = true, allow_hyphen_values = true)]
        file: Vec<PathBuf>,
        /// Append requests from paired browsers to this private JSONL file.
        #[arg(long)]
        inbox: Option<PathBuf>,
        /// Private attachment directory (defaults to <inbox>.files).
        #[arg(long, requires = "inbox", value_name = "DIR")]
        attachments: Option<PathBuf>,
        /// Per-file upload limit in MiB.
        #[arg(long, requires = "inbox", default_value_t = 25, value_parser = clap::value_parser!(u32).range(1..), value_name = "N")]
        attachment_max_mb: u32,
        /// Comma-separated fields to forward.
        #[arg(long, allow_hyphen_values = true)]
        fields: Option<String>,
        /// Maximum characters per string, including any ellipsis (1 to 8192, configured default: 8192).
        #[arg(long, value_parser = clap::value_parser!(u16).range(1..=i64::from(config::MAX_STRING_CHARS)))]
        max_string_chars: Option<u16>,
        /// Enable a shared, read-only viewing room and print its invite link.
        #[arg(long)]
        share: bool,
        /// Maximum simultaneous shared viewing sessions.
        #[arg(long, requires = "share", default_value_t = 30, value_parser = clap::value_parser!(u16).range(1..=100))]
        share_limit: u16,
        /// Override mistlib's connection limit when sharing (engine default: 30).
        #[arg(long, requires = "share", value_parser = clap::value_parser!(u32).range(1..))]
        share_max_connections: Option<u32>,
        /// Override mistlib's relay hop count when sharing (engine default: 2).
        #[arg(long, requires = "share")]
        share_hops: Option<u32>,
    },
    /// Show a code and approve a browser.
    Pair,
    /// Manage the running shared viewing room.
    Share {
        #[command(subcommand)]
        command: ShareCommand,
    },
    /// Manage paired browsers.
    Peers {
        #[command(subcommand)]
        command: PeerCommand,
    },
}

#[derive(Subcommand)]
enum ShareCommand {
    /// Replace the room and keys and print a new invite link.
    Rotate,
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
            inbox,
            attachments,
            attachment_max_mb,
            fields,
            max_string_chars,
            share,
            share_limit,
            share_max_connections,
            share_hops,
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
            let inbox = inbox
                .map(|path| {
                    inbox::Inbox::new(
                        path,
                        &file,
                        attachments,
                        u64::from(attachment_max_mb) * 1024 * 1024,
                    )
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
            service::run(
                &dir,
                config,
                tails,
                inbox,
                share.then_some(usize::from(share_limit)),
                net::TransportOverrides {
                    max_connections: share_max_connections,
                    hops: share_hops,
                },
            )?;
        }
        Some(Command::Share {
            command: ShareCommand::Rotate,
        }) => {
            println!("{}", ipc::rotate(&state::config_dir()?)?);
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
    fn parses_shared_viewing_commands() {
        let parse = |args: &[&str]| Cli::try_parse_from(args);
        let Some(Command::Serve {
            share: true,
            share_limit,
            ..
        }) = parse(&["livetail", "serve", "--file", "events.jsonl", "--share"])
            .unwrap()
            .command
        else {
            panic!("expected shared serving");
        };
        assert_eq!(share_limit, 30);
        assert!(parse(&[
            "livetail",
            "serve",
            "--file",
            "events.jsonl",
            "--share",
            "--share-limit",
            "20"
        ])
        .is_ok());
        assert!(parse(&[
            "livetail",
            "serve",
            "--file",
            "events.jsonl",
            "--share-limit",
            "20"
        ])
        .is_err());
        assert!(parse(&["livetail", "share", "rotate"]).is_ok());
    }

    #[test]
    fn forwards_only_explicit_share_transport_overrides() {
        let parse = |args: &[&str]| Cli::try_parse_from(args);
        let settings = |options: &[&str]| {
            let mut args = vec!["livetail", "serve", "--file", "events.jsonl", "--share"];
            args.extend_from_slice(options);
            let Some(Command::Serve {
                share_max_connections,
                share_hops,
                ..
            }) = parse(&args).unwrap().command
            else {
                panic!("expected shared serving");
            };
            net::TransportOverrides {
                max_connections: share_max_connections,
                hops: share_hops,
            }
            .settings()
        };
        let default = settings(&[]);
        assert!(default.get("maxConnectionCount").is_none());
        assert!(default.get("hopCount").is_none());
        let configured = settings(&["--share-max-connections", "64", "--share-hops", "0"]);
        assert_eq!(configured["maxConnectionCount"], 64);
        assert_eq!(configured["hopCount"], 0);
        assert_eq!(configured["signaling"], default["signaling"]);
        for option in ["--share-max-connections", "--share-hops"] {
            assert!(parse(&["livetail", "serve", "--file", "events.jsonl", option, "4"]).is_err());
        }
        assert!(parse(&[
            "livetail",
            "serve",
            "--file",
            "events.jsonl",
            "--share",
            "--share-max-connections",
            "0"
        ])
        .is_err());
    }

    #[test]
    fn attachment_options_require_an_inbox_and_positive_mebibytes() {
        let parse = |options: &[&str]| {
            let mut args = vec!["livetail", "serve", "--file", "events.jsonl"];
            args.extend_from_slice(options);
            Cli::try_parse_from(args)
        };
        assert!(parse(&["--attachments", "files"]).is_err());
        assert!(parse(&["--attachment-max-mb", "2"]).is_err());
        assert!(parse(&["--inbox", "inbox", "--attachment-max-mb", "0"]).is_err());
        assert!(matches!(
            parse(&["--inbox", "inbox"]).unwrap().command,
            Some(Command::Serve {
                attachments: None,
                attachment_max_mb: 25,
                ..
            })
        ));
        let configured = parse(&[
            "--inbox",
            "inbox",
            "--attachments",
            "files",
            "--attachment-max-mb",
            "2",
        ])
        .unwrap();
        assert!(matches!(configured.command,
            Some(Command::Serve { attachments: Some(dir), attachment_max_mb: 2, .. }) if dir == std::path::Path::new("files")));
    }

    #[test]
    fn parses_existing_commands_and_serve_options() {
        let cli = Cli::try_parse_from([
            "livetail",
            "serve",
            "--file",
            "-events.jsonl",
            "--file",
            "changes.jsonl",
            "--inbox",
            "requests.jsonl",
            "--fields",
            "type,id",
            "--max-string-chars",
            "8192",
        ])
        .unwrap();
        let Some(Command::Serve {
            file,
            inbox,
            fields,
            max_string_chars,
            ..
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
        assert_eq!(inbox, Some(PathBuf::from("requests.jsonl")));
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

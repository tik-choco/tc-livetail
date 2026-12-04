use anyhow::{anyhow, bail, ensure, Context, Result};
use serde_json::{json, Value};
use std::{fs, io::ErrorKind, path::Path};

pub const DEFAULT_RELAY: [&str; 3] = [
    "wss://nostr.fediverse.jp",
    "wss://relay-jp.nostr.wirednet.jp",
    "wss://relay.primal.net",
];

pub struct Config {
    pub relays: Vec<String>,
    pub view: Value,
    pub timestamp_field: String,
    pub history_hours: u64,
    pub history_events: usize,
    pub pair_seconds: u64,
    pub peer_days: u64,
    pub string_chars: usize,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            relays: DEFAULT_RELAY.map(String::from).into(),
            view: json!({}),
            timestamp_field: "timestamp".into(),
            history_hours: 6,
            history_events: 10_000,
            pair_seconds: 120,
            peer_days: 30,
            string_chars: 512,
        }
    }
}

impl Config {
    pub fn load(dir: &Path) -> Result<Self> {
        let path = dir.join("config.toml");
        match fs::read_to_string(&path) {
            Ok(content) => Self::parse(&content).context("Invalid config.toml"),
            Err(err) if err.kind() == ErrorKind::NotFound => Ok(Self::default()),
            Err(err) => Err(err.into()),
        }
    }

    // Flat TOML schema with string, integer and string-array values.
    fn parse(mut input: &str) -> Result<Self> {
        let mut config = Self::default();
        let mut seen = std::collections::HashSet::new();
        while !skip_space(&mut input).is_empty() {
            let (key, rest) = input.split_once('=').context("Expected a key and value")?;
            let key = key.trim();
            ensure!(seen.insert(key), "Duplicate key {key}");
            input = rest.trim_start_matches([' ', '\t']);
            match key {
                "relays" => config.relays = array(&mut input)?,
                "view" => {
                    config.view = serde_json::from_str(&string(&mut input)?)
                        .context("view must contain JSON")?
                }
                "timestamp_field" => config.timestamp_field = string(&mut input)?,
                "history_hours" => config.history_hours = number(&mut input)?,
                "history_events" => config.history_events = number(&mut input)?.try_into()?,
                "pair_seconds" => config.pair_seconds = number(&mut input)?,
                "peer_days" => config.peer_days = number(&mut input)?,
                "string_chars" => config.string_chars = number(&mut input)?.try_into()?,
                _ => bail!("Unknown key {key}"),
            }
            input = input.trim_start_matches([' ', '\t', '\r']);
            ensure!(
                input.is_empty() || input.starts_with(['\n', '#']),
                "Unexpected text after {key}"
            );
        }
        ensure!(
            (1..=16).contains(&config.relays.len())
                && config.relays.iter().all(|r| {
                    r.len() <= 2048
                        && !r.contains(char::is_whitespace)
                        && url::Url::parse(r).is_ok_and(|url| {
                            url.host().is_some()
                                && url.username().is_empty()
                                && url.password().is_none()
                                && (url.scheme() == "wss"
                                    || (url.scheme() == "ws"
                                        && matches!(
                                            url.host_str(),
                                            Some("127.0.0.1" | "localhost" | "[::1]")
                                        )))
                        })
                }),
            "Use secure relay URLs or a loopback relay"
        );
        ensure!(
            serde_json::to_vec(&config.view)?.len() <= 8192,
            "view exceeds 8 KiB"
        );
        ensure!(
            config.history_hours <= 24 * 365
                && (1..=100_000).contains(&config.history_events)
                && (1..=120).contains(&config.pair_seconds)
                && (1..=365).contains(&config.peer_days)
                && (1..=8192).contains(&config.string_chars),
            "Configuration value outside supported range"
        );
        Ok(config)
    }
}

fn skip_space<'a>(input: &mut &'a str) -> &'a str {
    loop {
        *input = input.trim_start();
        if !input.starts_with('#') {
            return input;
        }
        *input = input.split_once('\n').map_or("", |(_, rest)| rest);
    }
}

fn token(input: &mut &str, value: char) -> bool {
    if let Some(rest) = input.strip_prefix(value) {
        *input = rest;
        true
    } else {
        false
    }
}

fn array(input: &mut &str) -> Result<Vec<String>> {
    ensure!(token(input, '['), "Expected a string array");
    let mut result = Vec::new();
    while !skip_space(input).starts_with(']') {
        result.push(string(input)?);
        if !skip_space(input).starts_with(']') {
            ensure!(token(input, ','), "Expected a comma");
        }
    }
    token(input, ']');
    Ok(result)
}

fn string(input: &mut &str) -> Result<String> {
    if let Some(rest) = input.strip_prefix("'''") {
        let (value, rest) = rest
            .split_once("'''")
            .context("Unterminated multiline literal")?;
        *input = rest;
        return Ok(value
            .strip_prefix("\r\n")
            .or_else(|| value.strip_prefix('\n'))
            .unwrap_or(value)
            .into());
    }
    if let Some(rest) = input.strip_prefix('\'') {
        let (value, rest) = rest.split_once('\'').context("Unterminated literal")?;
        ensure!(!value.contains(['\n', '\r']), "Use a multiline literal");
        *input = rest;
        return Ok(value.into());
    }
    ensure!(input.starts_with('"'), "Expected a quoted string");
    let mut values = serde_json::Deserializer::from_str(input).into_iter::<String>();
    let value = values
        .next()
        .ok_or_else(|| anyhow!("Expected a string"))??;
    *input = &input[values.byte_offset()..];
    Ok(value)
}

fn number(input: &mut &str) -> Result<u64> {
    let end = input
        .find(|c: char| !(c.is_ascii_digit() || matches!(c, '+' | '_')))
        .unwrap_or(input.len());
    let value = input[..end]
        .replace('_', "")
        .parse()
        .context("Expected a nonnegative integer")?;
    *input = &input[end..];
    Ok(value)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_config_and_preserves_view() {
        let config = Config::parse("# Settings\nrelays = [\n 'wss://relay.example', # comment\n]\nview = '''\n{\"layout\": [1, false]}\n'''\nhistory_hours = 12\n").unwrap();
        assert_eq!(config.relays, ["wss://relay.example"]);
        assert_eq!(config.view, json!({"layout": [1, false]}));
        assert_eq!(config.history_hours, 12);
        assert!(Config::parse("relays = [").is_err());
        assert!(Config::parse("history_hours = 1\nhistory_hours = 2").is_err());
    }
}

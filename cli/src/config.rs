use anyhow::{anyhow, bail, ensure, Context, Result};
use serde_json::{json, Value};
use std::{
    fs,
    io::ErrorKind,
    path::Path,
    time::{Duration, Instant, SystemTime},
};

pub const MAX_STRING_CHARS: u16 = 8192;

pub struct Config {
    pub allow_roots: Vec<String>,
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
            allow_roots: Vec::new(),
            view: json!({}),
            timestamp_field: "timestamp".into(),
            history_hours: 6,
            history_events: 10_000,
            pair_seconds: 120,
            peer_days: 30,
            string_chars: usize::from(MAX_STRING_CHARS),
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
                "allow_roots" => config.allow_roots = array(&mut input)?,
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
            config
                .allow_roots
                .iter()
                .all(|root| crate::protocol::did_key(root).is_some()),
            "allow_roots must contain Ed25519 did:key values"
        );
        validate_view(&config.view)?;
        ensure!(
            config.history_hours <= 24 * 365
                && (1..=100_000).contains(&config.history_events)
                && (1..=120).contains(&config.pair_seconds)
                && (1..=365).contains(&config.peer_days)
                && (1..=usize::from(MAX_STRING_CHARS)).contains(&config.string_chars),
            "Configuration value outside supported range"
        );
        Ok(config)
    }
}

const VIEW_POLL: Duration = Duration::from_secs(2);

pub struct ViewReload {
    next: Instant,
    observed: Option<(SystemTime, u64)>,
}

impl ViewReload {
    pub fn new(now: Instant) -> Self {
        Self {
            next: now + VIEW_POLL,
            observed: None,
        }
    }

    pub fn poll(&mut self, dir: &Path, current: &mut Value, now: Instant) -> Result<bool> {
        if now < self.next {
            return Ok(false);
        }
        self.next = now + VIEW_POLL;
        let metadata = match fs::metadata(dir.join("config.toml")) {
            Ok(metadata) => metadata,
            Err(err) if err.kind() == ErrorKind::NotFound => {
                ensure!(self.observed.take().is_none(), "config.toml was removed");
                return Ok(false);
            }
            Err(err) => return Err(err.into()),
        };
        let stamp = (metadata.modified()?, metadata.len());
        if self.observed.replace(stamp) == Some(stamp) {
            return Ok(false);
        }
        // Record attempted revisions too, so a malformed edit is reported once.
        let new = Config::parse(&fs::read_to_string(dir.join("config.toml"))?)?.view;
        if new == *current {
            return Ok(false);
        }
        *current = new;
        Ok(true)
    }
}

fn view_text(value: &Value) -> bool {
    value
        .as_str()
        .is_some_and(|text| !text.trim().is_empty() && text.encode_utf16().count() <= 160)
}

fn view_path(value: &Value) -> bool {
    view_text(value)
        && value
            .as_str()
            .unwrap()
            .split('.')
            .all(|part| !part.trim().is_empty())
}

fn view_list(value: &Value, max: usize, valid: fn(&Value) -> bool) -> bool {
    value
        .as_array()
        .is_some_and(|items| items.len() <= max && items.iter().all(valid))
}

fn view_number(value: &Value, max: u64) -> bool {
    value
        .as_f64()
        .is_some_and(|number| number >= 1.0 && number <= max as f64 && number.fract() == 0.0)
}

fn view_title(value: &Value) -> bool {
    view_text(value)
        || value.as_object().is_some_and(|title| {
            !title.is_empty()
                && title.iter().all(|(locale, text)| {
                    matches!(locale.as_str(), "en" | "ja" | "zh") && view_text(text)
                })
        })
}

fn view_filter(value: &Value) -> bool {
    value.as_object().is_some_and(|filter| {
        filter.len() <= 32
            && filter.iter().all(|(key, values)| {
                view_path(&Value::String(key.clone()))
                    && view_list(values, 128, |value| !value.is_array() && !value.is_object())
            })
    })
}

fn view_flag_group(value: &Value) -> bool {
    view_path(value)
        && value
            .as_str()
            .and_then(|by| by.strip_prefix("flag:"))
            .is_some_and(|name| view_path(&Value::String(name.to_owned())))
}

fn view_kpi_tile(tile: &Value) -> bool {
    let Some(tile) = tile.as_object() else {
        return false;
    };
    let metric = tile.get("metric").and_then(Value::as_str);
    matches!(
        metric,
        Some("successRate" | "closed" | "medianDuration" | "measurePerSuccess" | "eventCount")
    ) && tile.get("title").is_none_or(view_title)
        && tile
            .get("better")
            .is_none_or(|value| matches!(value.as_str(), Some("higher" | "lower")))
        && tile.get("measure").is_none_or(view_path)
        && (metric != Some("measurePerSuccess") || tile.contains_key("measure"))
        && tile.get("filter").is_none_or(view_filter)
        && tile.get("by").is_none_or(view_flag_group)
        && ["successOutcomes", "failureOutcomes"].iter().all(|field| {
            tile.get(*field)
                .is_none_or(|value| view_list(value, 128, view_text))
        })
}

fn validate_view(view: &Value) -> Result<()> {
    ensure!(
        serde_json::to_vec(view)?.len() <= 8192,
        "view exceeds 8 KiB"
    );
    let view = view.as_object().context("view must be a JSON object")?;
    ensure!(
        view.get("typeField").is_none_or(|value| view_path(value)
            || (view_list(value, 16, view_path) && !value.as_array().unwrap().is_empty())),
        "Invalid view.typeField"
    );
    ensure!(view.get("time").is_none_or(view_path), "Invalid view.time");
    ensure!(
        view.get("window")
            .is_none_or(|value| matches!(value.as_str(), Some("5m" | "30m" | "1h" | "6h" | "24h"))),
        "Invalid view.window"
    );
    if let Some(entity) = view.get("entity") {
        let entity = entity
            .as_object()
            .context("view.entity must be an object")?;
        ensure!(
            entity
                .get("id")
                .is_none_or(|value| view_list(value, 16, view_path)
                    && !value.as_array().unwrap().is_empty()),
            "Invalid view.entity.id"
        );
        ensure!(
            entity.get("label").is_none_or(view_path),
            "Invalid view.entity.label"
        );
        ensure!(
            entity
                .get("fields")
                .is_none_or(|value| view_list(value, 32, view_path)),
            "Invalid view.entity.fields"
        );
        ensure!(
            entity
                .get("detail")
                .is_none_or(|value| value.as_object().is_some_and(|detail| {
                    detail
                        .get("fields")
                        .is_none_or(|fields| view_list(fields, 32, view_path))
                })),
            "Invalid view.entity.detail"
        );
        ensure!(
            entity
                .get("actor")
                .is_none_or(|value| view_list(value, 16, view_path)),
            "Invalid view.entity.actor"
        );
        ensure!(
            entity
                .get("flags")
                .is_none_or(|value| value.as_object().is_some_and(|flags| {
                    flags.len() <= 16
                        && flags.iter().all(|(name, flag)| {
                            view_path(&Value::String(name.clone()))
                                && flag.as_object().is_some_and(|flag| {
                                    flag.get("title").is_none_or(view_title)
                                        && flag.get("filter").is_some_and(view_filter)
                                })
                        })
                })),
            "Invalid view.entity.flags"
        );
        for field in ["staleAfterMinutes", "expireAfterMinutes"] {
            ensure!(
                entity
                    .get(field)
                    .is_none_or(|value| view_number(value, 10_080)),
                "Invalid view.entity.{field}"
            );
        }
        ensure!(
            entity
                .get("measures")
                .is_none_or(|value| value.as_object().is_some_and(|measures| {
                    measures.len() <= 16
                        && measures.iter().all(|(name, path)| {
                            view_path(&Value::String(name.clone())) && view_path(path)
                        })
                })),
            "Invalid view.entity.measures"
        );
        if let Some(stages) = entity.get("stages") {
            let stages = stages
                .as_array()
                .context("view.entity.stages must be an array")?;
            ensure!(
                !stages.is_empty() && stages.len() <= 24,
                "Invalid view.entity.stages"
            );
            for stage in stages {
                ensure!(
                    stage.get("name").is_some_and(view_text)
                        && stage
                            .get("on")
                            .is_some_and(|on| view_list(on, 128, view_text)
                                && !on.as_array().unwrap().is_empty()),
                    "Each view stage needs a name and event types"
                );
                ensure!(
                    stage.get("title").is_none_or(view_title),
                    "Invalid view stage title"
                );
            }
        }
        if let Some(done) = entity.get("done") {
            let done = done
                .as_object()
                .context("view.entity.done must be an object")?;
            ensure!(
                done.len() <= 24
                    && done.iter().all(|(key, types)| {
                        !key.trim().is_empty()
                            && key.encode_utf16().count() <= 160
                            && view_list(types, 128, view_text)
                    }),
                "Invalid view.entity.done"
            );
        }
    }
    if let Some(panels) = view.get("panels") {
        let panels = panels.as_array().context("view.panels must be an array")?;
        ensure!(panels.len() <= 16, "view.panels allows up to 16 panels");
        for panel in panels {
            let panel = panel
                .as_object()
                .context("Each view panel must be an object")?;
            ensure!(
                panel.get("kind").is_some_and(view_text),
                "Each view panel needs a kind"
            );
            ensure!(
                panel.get("title").is_none_or(view_title),
                "Invalid view panel title"
            );
            for field in [
                "by",
                "laneBy",
                "sort",
                "sum",
                "field",
                "measure",
                "failureBy",
            ] {
                ensure!(
                    panel.get(field).is_none_or(view_path),
                    "Invalid view panel {field}"
                );
            }
            for (field, max) in [
                ("hours", 168),
                ("bucketMinutes", 1440),
                ("top", 50),
                ("short", 160),
            ] {
                ensure!(
                    panel.get(field).is_none_or(|value| view_number(value, max)),
                    "Invalid view panel {field}"
                );
            }
            for field in ["columns", "measures"] {
                ensure!(
                    panel
                        .get(field)
                        .is_none_or(|value| view_list(value, 16, view_path)),
                    "Invalid view panel {field}"
                );
            }
            ensure!(
                panel.get("filter").is_none_or(view_filter),
                "Invalid view panel filter"
            );
            if panel.get("kind").and_then(Value::as_str) == Some("kpi") {
                ensure!(
                    panel.get("by").is_none_or(view_flag_group),
                    "Invalid KPI group"
                );
                ensure!(
                    panel
                        .get("tiles")
                        .is_some_and(|tiles| view_list(tiles, 16, view_kpi_tile)
                            && !tiles.as_array().unwrap().is_empty()),
                    "Invalid KPI tiles"
                );
            }
            if panel.get("kind").and_then(Value::as_str) == Some("graph") {
                ensure!(
                    panel.get("groupBy").is_none_or(view_path),
                    "Invalid graph groupBy"
                );
                ensure!(
                    panel
                        .get("recent")
                        .is_none_or(|value| view_number(value, 50)),
                    "Invalid graph recent"
                );
            }
            ensure!(
                panel.get("versionMarks").is_none_or(Value::is_boolean),
                "Invalid view panel versionMarks"
            );
            if let Some(marks) = panel.get("marks") {
                ensure!(
                    marks.get("by").is_some_and(view_path)
                        && marks.get("filter").is_none_or(view_filter)
                        && marks.get("note").is_none_or(view_path),
                    "Invalid view panel marks"
                );
            }
            if let Some(notes) = panel.get("notes") {
                ensure!(
                    notes.get("text").is_some_and(view_path)
                        && notes.get("filter").is_none_or(view_filter),
                    "Invalid view panel notes"
                );
            }
        }
    }
    Ok(())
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
        let config = Config::parse(
            "# Settings\nview = '''\n{\"layout\": [1, false]}\n'''\nhistory_hours = 12\n",
        )
        .unwrap();
        assert_eq!(config.view, json!({"layout": [1, false]}));
        assert_eq!(config.history_hours, 12);
        assert!(Config::parse("history_hours = 1\nhistory_hours = 2").is_err());
    }

    #[test]
    fn validates_view_options_and_encrypted_record_size() {
        for invalid in [
            json!([]),
            json!({"typeField": "event..type"}),
            json!({"entity": {"id": [], "stages": []}}),
            json!({"entity": {"stages": [{"name": "test", "on": [5]}]}}),
            json!({"entity": {"staleAfterMinutes": 0}}),
            json!({"panels": [{"kind": "rate", "bucketMinutes": 0}]}),
            json!({"panels": [{"kind": "latest", "filter": {"type": [{}]}}]}),
            json!({"extra": "x".repeat(8192)}),
        ] {
            assert!(validate_view(&invalid).is_err(), "Accepted {invalid}");
        }
        assert!(validate_view(&json!({
            "entity": {"id": ["job", "run"], "done": {"succeeded": ["finished"]}},
            "panels": [{"kind": "latest", "filter": {"test.ok": [true, null]}}],
            "extension": {"anything": true}
        }))
        .is_ok());
    }

    #[test]
    fn validates_the_view_time_window() {
        assert!(validate_view(&json!({})).is_ok());
        for window in ["5m", "30m", "1h", "6h", "24h"] {
            assert!(validate_view(&json!({"window": window})).is_ok());
        }
        for window in [json!(null), json!(60), json!(true), json!("15m")] {
            assert!(validate_view(&json!({"window": window})).is_err());
        }
    }

    #[test]
    fn validates_measure_expiry_version_and_title_options() {
        assert!(validate_view(&json!({
            "typeField": ["type", "action"],
            "entity": {"measures": {"tokens": "usage.total"}, "expireAfterMinutes": 180},
            "panels": [
                {"kind": "timeline", "versionMarks": true, "measures": ["tokens"]},
                {"kind": "breakdown", "sum": "usage.total", "by": "model"},
                {"kind": "outcomes", "by": "family", "measure": "tokens"},
                {"kind": "versions", "title": {"en": "Versions", "ja": "バージョンの歴史"}, "field": "version", "short": 7,
                 "marks": {"filter": {"file": ["changes"]}, "by": "action", "note": "reason"},
                 "notes": {"filter": {"type": ["version_note"]}, "text": "subject"}, "failureBy": "error.category"}
            ]
        })).is_ok());
        for invalid in [
            json!({"typeField": []}),
            json!({"entity": {"measures": {"tokens": false}}}),
            json!({"entity": {"expireAfterMinutes": 0}}),
            json!({"panels": [{"kind": "versions", "marks": {"by": "action", "filter": {"file": "changes"}}}]}),
            json!({"panels": [{"kind": "versions", "notes": {"text": " "}}]}),
            json!({"panels": [{"kind": "outcomes", "title": {"ja": 7}}]}),
            json!({"panels": [{"kind": "timeline", "versionMarks": "true"}]}),
        ] {
            assert!(validate_view(&invalid).is_err(), "Accepted {invalid}");
        }
    }

    #[test]
    fn validates_job_detail_flags_actor_and_kpi_tiles() {
        assert!(validate_view(&json!({
            "entity": {
                "detail": {"fields": ["repo", "change.url"]},
                "actor": ["family", "model", "effort", "role"],
                "flags": {"reviewed": {"title": {"en": "Reviewed"}, "filter": {"origin": ["owner"]}}}
            },
            "panels": [
                {"kind": "outcomes", "by": "flag:reviewed"},
                {"kind": "kpi", "filter": {"flag:reviewed": [true]}, "tiles": [
                    {"metric": "successRate", "successOutcomes": ["passed"], "failureOutcomes": ["failed", "lost"]},
                    {"metric": "measurePerSuccess", "measure": "tokens", "better": "lower"},
                    {"metric": "eventCount", "by": "flag:reviewed", "filter": {"type": ["review_submitted"]}}
                ]}
            ]
        })).is_ok());
        for invalid in [
            json!({"entity": {"detail": {"fields": ["meta..url"]}}}),
            json!({"entity": {"actor": "model"}}),
            json!({"entity": {"flags": {"reviewed": {"filter": {"origin": "owner"}}}}}),
            json!({"entity": {"flags": {"reviewed": {}}}}),
            json!({"panels": [{"kind": "kpi", "tiles": []}]}),
            json!({"panels": [{"kind": "kpi", "by": "repo", "tiles": [{"metric": "closed"}]}]}),
            json!({"panels": [{"kind": "kpi", "tiles": [{"metric": "measurePerSuccess"}]}]}),
            json!({"panels": [{"kind": "kpi", "tiles": [{"metric": "closed", "better": "smaller"}]}]}),
        ] {
            assert!(validate_view(&invalid).is_err(), "Accepted {invalid}");
        }
    }

    #[test]
    fn reloads_changed_views_at_the_poll_interval_and_preserves_the_last_valid_view() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.toml");
        let start = Instant::now();
        let mut reload = ViewReload::new(start);
        let mut config = Config::default();
        let poll = |reload: &mut ViewReload, config: &mut Config, interval: u32| {
            reload.poll(dir.path(), &mut config.view, start + VIEW_POLL * interval)
        };

        fs::write(&path, "view = '{}'").unwrap();
        assert!(!poll(&mut reload, &mut config, 0).unwrap());
        assert!(!poll(&mut reload, &mut config, 1).unwrap());

        fs::write(
            &path,
            "history_hours = 12\nview = '{\"panels\":[{\"kind\":\"latest\"}]}'",
        )
        .unwrap();
        assert!(poll(&mut reload, &mut config, 2).unwrap());
        let previous = config.view.clone();
        assert_eq!(previous, json!({"panels": [{"kind": "latest"}]}));
        assert_eq!(config.history_hours, 6);

        fs::write(&path, "view = '{\"entity\":{\"id\":[false]}}'").unwrap();
        assert!(poll(&mut reload, &mut config, 3).is_err());
        assert!(!poll(&mut reload, &mut config, 4).unwrap());
        assert_eq!(config.view, previous);

        fs::write(&path, "view = '''").unwrap();
        assert!(poll(&mut reload, &mut config, 5).is_err());
        assert_eq!(config.view, previous);

        // Detect an equal-length edit by modification time alone.
        fs::write(&path, "view = '{\"typeField\":\"kind\"}'").unwrap();
        assert!(poll(&mut reload, &mut config, 6).unwrap());
        let stamp = fs::metadata(&path).unwrap().modified().unwrap();
        fs::write(&path, "view = '{\"typeField\":\"name\"}'").unwrap();
        fs::File::open(&path)
            .unwrap()
            .set_modified(stamp + VIEW_POLL)
            .unwrap();
        assert!(poll(&mut reload, &mut config, 7).unwrap());
        assert_eq!(config.view, json!({"typeField": "name"}));
        fs::remove_file(&path).unwrap();
        assert!(poll(&mut reload, &mut config, 8).is_err());
        assert_eq!(config.view, json!({"typeField": "name"}));
        assert!(!poll(&mut reload, &mut config, 9).unwrap());
        fs::write(&path, "history_hours = 3").unwrap();
        assert!(poll(&mut reload, &mut config, 10).unwrap());
        assert_eq!(config.view, json!({}));
    }

    #[test]
    fn reads_trusted_root_dids() {
        use crate::protocol::did;
        use ed25519_dalek::SigningKey;

        let root = did(&SigningKey::from_bytes(&[3; 32]).verifying_key());
        let config = Config::parse(&format!("allow_roots = [\n '{root}', # comment\n]\n")).unwrap();
        assert_eq!(config.allow_roots, [root]);
        assert!(Config::parse(r#"allow_roots = ["did:key:invalid"]"#).is_err());
        assert!(Config::parse("").unwrap().allow_roots.is_empty());
    }

    #[test]
    fn validates_graph_options_and_stage_titles() {
        assert!(validate_view(&json!({"panels": [{"kind": "graph"}]})).is_ok());
        assert!(validate_view(&json!({
            "entity": {"stages": [
                {"name": "queued", "on": ["enqueued"], "title": {"en": "Queued", "ja": "待機中", "zh": "排队中"}},
                {"name": "running", "on": ["started"], "title": "Running"}
            ]},
            "panels": [
                {"kind": "graph", "groupBy": "job.repo", "recent": 50, "title": "Flow"},
                {"kind": "graph", "recent": 1, "title": {"en": "Flow"}}
            ]
        })).is_ok());
        for panel in [
            json!({"kind": "graph", "groupBy": "repo..name"}),
            json!({"kind": "graph", "groupBy": ["repo"]}),
            json!({"kind": "graph", "recent": 0}),
            json!({"kind": "graph", "recent": 51}),
            json!({"kind": "graph", "recent": 1.5}),
            json!({"kind": "graph", "title": {"ja": true}}),
        ] {
            assert!(validate_view(&json!({"panels": [panel]})).is_err());
        }
        for title in [
            json!(" "),
            json!({}),
            json!({"fr": "Attente"}),
            json!({"ja": 7}),
        ] {
            assert!(validate_view(&json!({"entity": {"stages": [
                {"name": "queued", "on": ["enqueued"], "title": title}
            ]}}))
            .is_err());
        }
    }
}

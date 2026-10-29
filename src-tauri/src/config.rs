//! User configuration (`<config dir>/orbit/config.toml`) and custom themes.
//!
//! The frontend owns the full settings schema and edits the file as a whole
//! (`load_raw` / `save_raw`). The backend reads only the few values it needs,
//! through the typed [`Config`], ignoring everything else.

use std::fs;
use std::path::PathBuf;

use serde::Deserialize;

use crate::error::{other, Error, Result};

#[derive(Debug, Clone, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct TerminalSettings {
    pub shell_integration: bool,
    /// Folder new local shells start in; empty means the home folder.
    pub start_directory: String,
}

impl Default for TerminalSettings {
    fn default() -> Self {
        Self {
            shell_integration: true,
            start_directory: String::new(),
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Security {
    /// Lock the password vault after this many idle minutes; 0 disables auto-lock.
    pub auto_lock_minutes: u32,
}

impl Default for Security {
    fn default() -> Self {
        Self {
            auto_lock_minutes: 15,
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Ssh {
    pub keepalive_seconds: u64,
    pub connect_timeout: u64,
}

impl Default for Ssh {
    fn default() -> Self {
        Self {
            keepalive_seconds: 15,
            connect_timeout: 15,
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Sftp {
    /// "rename" keeps both files ("name (1)"), "overwrite" replaces.
    pub conflict: String,
}

impl Default for Sftp {
    fn default() -> Self {
        Self {
            conflict: "rename".into(),
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Appearance {
    /// GPU compositing in the Linux webview: "auto", "on" or "off".
    pub gpu: String,
}

impl Default for Appearance {
    fn default() -> Self {
        Self { gpu: "auto".into() }
    }
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Config {
    pub appearance: Appearance,
    pub terminal: TerminalSettings,
    pub security: Security,
    pub ssh: Ssh,
    pub sftp: Sftp,
}

pub fn config_dir() -> PathBuf {
    dirs::config_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("orbit")
}

fn config_path() -> PathBuf {
    config_dir().join("config.toml")
}

/// The backend's view of the settings. A broken file falls back to defaults.
pub fn load() -> Config {
    let path = config_path();
    match fs::read_to_string(&path) {
        Ok(text) => toml::from_str(&text).unwrap_or_else(|e| {
            log::warn!("invalid {}: {e}; using defaults", path.display());
            Config::default()
        }),
        Err(_) => Config::default(),
    }
}

/// The whole settings file as JSON (an empty object if there is none yet).
pub fn load_raw() -> serde_json::Value {
    fs::read_to_string(config_path())
        .ok()
        .and_then(|t| toml::from_str::<toml::Value>(&t).ok())
        .and_then(|v| serde_json::to_value(v).ok())
        .unwrap_or_else(|| serde_json::json!({}))
}

/// TOML has no null: drop null values (and empty tables they leave behind).
fn strip_nulls(v: serde_json::Value) -> Option<serde_json::Value> {
    match v {
        serde_json::Value::Null => None,
        serde_json::Value::Object(map) => Some(serde_json::Value::Object(
            map.into_iter()
                .filter_map(|(k, v)| strip_nulls(v).map(|v| (k, v)))
                .collect(),
        )),
        serde_json::Value::Array(a) => Some(serde_json::Value::Array(
            a.into_iter().filter_map(strip_nulls).collect(),
        )),
        other => Some(other),
    }
}

pub fn save_raw(value: serde_json::Value) -> Result<()> {
    let value = strip_nulls(value).unwrap_or_else(|| serde_json::json!({}));
    if !value.is_object() {
        return Err(Error::Other("settings must be an object".into()));
    }
    let toml_value: toml::Value = serde_json::from_value(value).map_err(other)?;
    let dir = config_dir();
    fs::create_dir_all(dir.join("themes"))?;
    let tmp = config_path().with_extension("toml.tmp");
    fs::write(&tmp, toml::to_string_pretty(&toml_value).map_err(other)?)?;
    fs::rename(tmp, config_path())?;
    Ok(())
}

/// Raw JSON of every `themes/*.json`; the frontend validates them.
pub fn user_themes() -> Vec<serde_json::Value> {
    let Ok(entries) = fs::read_dir(config_dir().join("themes")) else {
        return Vec::new();
    };
    entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x == "json"))
        .filter_map(|p| {
            let text = fs::read_to_string(&p).ok()?;
            serde_json::from_str(&text)
                .map_err(|e| log::warn!("bad theme {}: {e}", p.display()))
                .ok()
        })
        .collect()
}

/// Small named JSON documents the UI keeps between runs (e.g. the open tabs).
pub fn state_path(name: &str) -> Result<PathBuf> {
    if name.is_empty()
        || !name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        return Err(Error::Other("bad state name".into()));
    }
    Ok(config_dir().join("state").join(format!("{name}.json")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn typed_view_ignores_unknown_and_fills_defaults() {
        let cfg: Config =
            toml::from_str("[ssh]\nkeepaliveSeconds = 30\n[appearance]\nlineHeight = 1.4\n")
                .unwrap();
        assert_eq!(cfg.ssh.keepalive_seconds, 30);
        assert_eq!(cfg.ssh.connect_timeout, 15);
        assert!(cfg.terminal.shell_integration);
        assert_eq!(cfg.security.auto_lock_minutes, 15);
    }

    #[test]
    fn nulls_are_dropped_for_toml() {
        let v = serde_json::json!({ "a": { "b": null, "c": 1 }, "d": [1, null] });
        assert_eq!(
            strip_nulls(v).unwrap(),
            serde_json::json!({ "a": { "c": 1 }, "d": [1] })
        );
    }

    #[test]
    fn state_names_are_safe() {
        assert!(state_path("session").is_ok());
        assert!(state_path("../x").is_err());
    }
}

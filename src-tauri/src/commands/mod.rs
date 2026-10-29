//! Tauri commands exposed to the frontend.

pub mod db;
pub mod hosts;
pub mod metrics;
pub mod notebooks;
pub mod plugins;
pub mod sftp;
pub mod ssh;
pub mod suggest;
pub mod vault;
pub mod vnc;

use std::path::PathBuf;
use std::sync::Arc;

use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::State;

use crate::config;
use crate::error::{Error, Result};
use crate::session::local::{LocalPty, SpawnOptions};
use crate::session::shells::{self, ShellProfile};
use crate::session::{SessionEvent, SessionManager};

#[tauri::command]
pub fn list_shells() -> Vec<ShellProfile> {
    shells::detect()
}

/// `NAME`, `_NAME_2`: what shells accept as a variable name.
fn valid_env_name(name: &str) -> bool {
    let mut chars = name.chars();
    chars
        .next()
        .is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

// Tauri passes the arguments by name from JS; a struct would only add a layer.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub fn session_spawn_local(
    manager: State<'_, Arc<SessionManager>>,
    shell_id: Option<String>,
    cwd: Option<String>,
    env: Option<Vec<(String, String)>>,
    cols: u16,
    rows: u16,
    on_data: Channel<InvokeResponseBody>,
    on_event: Channel<SessionEvent>,
) -> Result<String> {
    let all = shells::detect();
    let profile = shell_id
        .and_then(|id| all.iter().find(|p| p.id == id).cloned())
        .or_else(|| all.first().cloned())
        .ok_or_else(|| Error::Other("no shell found".into()))?;
    let settings = config::load();
    // An explicit cwd (e.g. a split of a pane) wins over the configured start folder.
    let cwd = cwd.or_else(|| {
        let dir = settings.terminal.start_directory.trim().to_string();
        (!dir.is_empty()).then_some(dir)
    });
    let cwd = cwd.map(|c| match c.strip_prefix('~') {
        Some(rest) => dirs::home_dir()
            .map(|h| {
                h.join(rest.trim_start_matches(['/', '\\']))
                    .to_string_lossy()
                    .into_owned()
            })
            .unwrap_or(c.clone()),
        None => c,
    });
    let mut profile = if settings.terminal.shell_integration {
        crate::session::integration::apply(&profile, &crate::session::integration::default_dir())
    } else {
        profile
    };
    // An environment set (dev / stage / prod) chosen for this tab.
    profile.env.extend(
        env.unwrap_or_default()
            .into_iter()
            .filter(|(k, _)| valid_env_name(k)),
    );

    // Reserved first: the shell may exit before `insert` below.
    let id = manager.reserve();
    let mgr = manager.inner().clone();
    let exit_id = id.clone();

    let pty = LocalPty::spawn(
        SpawnOptions {
            profile,
            cwd: cwd.map(PathBuf::from),
            cols,
            rows,
        },
        move |bytes| {
            let _ = on_data.send(InvokeResponseBody::Raw(bytes));
        },
        move |code| {
            log::info!("session {exit_id} exited with {code:?}");
            mgr.finish(&exit_id);
            let _ = on_event.send(SessionEvent::Exit { code, reason: None });
        },
    )
    .inspect_err(|_| manager.cancel(&id))?;
    // False if it already exited; the exit event has been sent either way.
    manager.insert(id.clone(), Box::new(pty));
    Ok(id)
}

#[tauri::command]
pub fn session_write(
    manager: State<'_, Arc<SessionManager>>,
    id: String,
    data: String,
) -> Result<()> {
    manager.with(&id, |s| s.write(data.as_bytes()))
}

/// Types the host's saved password and Enter into a session (answering a sudo
/// prompt). The password goes from the vault to the server without passing
/// through the webview.
#[tauri::command]
pub fn session_type_password(
    manager: State<'_, Arc<SessionManager>>,
    vault: State<'_, Arc<crate::vault::Vault>>,
    id: String,
    host_id: String,
) -> Result<()> {
    use crate::hosts::secrets::{self, SecretKind};
    if !vault.status().unlocked {
        return Err(Error::coded("vault.locked", "the vault is locked"));
    }
    let password = secrets::get(&vault, &host_id, SecretKind::Password)
        .ok_or_else(|| Error::coded("vault.no_password", "no saved password for this host"))?;
    let mut data = zeroize::Zeroizing::new(password.into_bytes());
    data.push(b'\r');
    manager.with(&id, |s| s.write(&data))
}

#[tauri::command]
pub fn session_resize(
    manager: State<'_, Arc<SessionManager>>,
    id: String,
    cols: u16,
    rows: u16,
) -> Result<()> {
    manager.with(&id, |s| s.resize(cols, rows))
}

#[tauri::command]
pub fn session_close(manager: State<'_, Arc<SessionManager>>, id: String) -> Result<()> {
    if let Some(mut s) = manager.remove(&id) {
        s.kill()?;
    }
    Ok(())
}

/// The settings file as JSON; the frontend merges it over its defaults.
#[tauri::command]
pub fn config_load() -> serde_json::Value {
    config::load_raw()
}

#[tauri::command]
pub fn config_save(config: serde_json::Value) -> Result<()> {
    config::save_raw(config)
}

#[tauri::command]
pub fn state_load(name: String) -> Result<Option<serde_json::Value>> {
    let path = config::state_path(&name)?;
    Ok(std::fs::read_to_string(path)
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok()))
}

#[tauri::command]
pub fn state_save(name: String, data: serde_json::Value) -> Result<()> {
    let path = config::state_path(&name)?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    std::fs::write(
        path,
        serde_json::to_vec_pretty(&data).map_err(crate::error::other)?,
    )?;
    Ok(())
}

/// Reads or writes a text file the user picked in a dialog (settings export/import).
#[tauri::command]
pub fn file_read_text(path: String) -> Result<String> {
    Ok(std::fs::read_to_string(path)?)
}

#[tauri::command]
pub fn file_write_text(path: String, text: String) -> Result<()> {
    Ok(std::fs::write(path, text)?)
}

/// Appends to a text file, creating it (session logs).
#[tauri::command]
pub fn file_append_text(path: String, text: String) -> Result<()> {
    use std::io::Write;
    let mut f = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)?;
    Ok(f.write_all(text.as_bytes())?)
}

#[tauri::command]
pub fn themes_list_user() -> Vec<serde_json::Value> {
    config::user_themes()
}

#[tauri::command]
pub fn config_dir() -> String {
    config::config_dir().to_string_lossy().into_owned()
}

/// Frontend errors are mirrored to the backend's stderr so they show up in `tauri dev` logs.
#[tauri::command]
pub fn frontend_log(level: String, message: String) {
    eprintln!("[webview:{level}] {message}");
}

#[tauri::command]
pub fn platform_info() -> crate::platform::PlatformInfo {
    crate::platform::info()
}

#[cfg(test)]
mod env_tests {
    use super::valid_env_name;

    #[test]
    fn accepts_shell_variable_names_only() {
        for ok in ["A", "_X", "DB_HOST_2"] {
            assert!(valid_env_name(ok), "{ok}");
        }
        for bad in ["", "2A", "A-B", "A B", "PATH=x", "Ж"] {
            assert!(!valid_env_name(bad), "{bad}");
        }
    }
}

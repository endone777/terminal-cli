//! Running plugin steps on the server of an SSH tab.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use serde::Serialize;
use tauri::ipc::Channel;
use tauri::State;
use tokio::sync::oneshot;

use super::suggest::ssh_conn;
use crate::error::{Error, Result};
use crate::hosts::secrets::{self, SecretKind};
use crate::runner::{self, RunEvent};
use crate::session::SessionManager;
use crate::vault::Vault;

/// Cancel handles of running steps, by the id the UI gave them.
#[derive(Default)]
pub struct Runs(Mutex<HashMap<String, oneshot::Sender<()>>>);

#[derive(Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum RunOutput {
    Out { text: String },
    Err { text: String },
}

/// Runs a script on the SSH server of `session_id`; returns its exit code.
/// `as_root` goes through sudo: with `password`, else the host's saved password
/// (when the vault is unlocked), else passwordless sudo.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn plugin_run(
    manager: State<'_, Arc<SessionManager>>,
    runs: State<'_, Arc<Runs>>,
    vault: State<'_, Arc<Vault>>,
    run_id: String,
    session_id: String,
    host_id: Option<String>,
    script: String,
    as_root: bool,
    password: Option<String>,
    on_output: Channel<RunOutput>,
) -> Result<Option<u32>> {
    let conn = ssh_conn(&manager, &session_id)
        .ok_or_else(|| Error::coded("runner.no_server", "not connected to a server"))?;
    let password = password.or_else(|| {
        let id = host_id.as_deref()?;
        vault
            .status()
            .unlocked
            .then(|| secrets::get(&vault, id, SecretKind::Password))
            .flatten()
    });
    let (tx, rx) = oneshot::channel();
    runs.0.lock().unwrap().insert(run_id.clone(), tx);
    let result = runner::run(&conn, &script, as_root, password.as_deref(), rx, |e| {
        let _ = on_output.send(match e {
            RunEvent::Out(text) => RunOutput::Out { text },
            RunEvent::Err(text) => RunOutput::Err { text },
        });
    })
    .await;
    runs.0.lock().unwrap().remove(&run_id);
    match result? {
        Some(runner::SUDO_FAILED) if as_root => Err(Error::coded(
            "runner.sudo_failed",
            "sudo refused the password",
        )),
        code => Ok(code),
    }
}

#[tauri::command]
pub fn plugin_cancel(runs: State<'_, Arc<Runs>>, run_id: String) {
    if let Some(tx) = runs.0.lock().unwrap().remove(&run_id) {
        let _ = tx.send(());
    }
}

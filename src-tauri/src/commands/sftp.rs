//! SFTP commands: one SFTP channel per SSH session, background transfers, remote editing.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use russh_sftp::client::SftpSession;
use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;

use crate::error::{other, Error, Result};
use crate::session::SessionManager;
use crate::sftp::client::{self as sftp, Entry};
use crate::sftp::transfer::{self, Progress, TransferEvent};

#[derive(Default)]
pub struct SftpHub {
    sessions: Mutex<HashMap<String, Arc<SftpSession>>>,
    cancels: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

impl SftpHub {
    async fn get(&self, manager: &SessionManager, session_id: &str) -> Result<Arc<SftpSession>> {
        if let Some(s) = self.sessions.lock().unwrap().get(session_id).cloned() {
            return Ok(s);
        }
        let conn = manager
            .with(session_id, |s| Ok(s.ssh_connection()))?
            .ok_or_else(|| Error::coded("sftp.not_ssh", "not an SSH session"))?;
        let s = Arc::new(sftp::open(&conn).await?);
        self.sessions
            .lock()
            .unwrap()
            .insert(session_id.to_string(), s.clone());
        Ok(s)
    }

    /// Drops a cached SFTP channel that stopped working (e.g. after a reconnect).
    fn forget(&self, session_id: &str) {
        self.sessions.lock().unwrap().remove(session_id);
    }

    fn register(&self) -> (String, Arc<AtomicBool>) {
        let id = uuid::Uuid::new_v4().to_string();
        let flag = Arc::new(AtomicBool::new(false));
        self.cancels
            .lock()
            .unwrap()
            .insert(id.clone(), flag.clone());
        (id, flag)
    }

    fn finish(&self, id: &str) {
        self.cancels.lock().unwrap().remove(id);
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Listing {
    pub path: String,
    pub entries: Vec<Entry>,
}

#[tauri::command]
pub async fn sftp_list(
    hub: State<'_, Arc<SftpHub>>,
    manager: State<'_, Arc<SessionManager>>,
    session_id: String,
    path: String,
) -> Result<Listing> {
    let s = hub.get(&manager, &session_id).await?;
    let path = sftp::realpath(&s, if path.is_empty() { "." } else { &path }).await?;
    let entries = sftp::list(&s, &path).await?;
    Ok(Listing { path, entries })
}

#[tauri::command]
pub async fn sftp_mkdir(
    hub: State<'_, Arc<SftpHub>>,
    manager: State<'_, Arc<SessionManager>>,
    session_id: String,
    path: String,
) -> Result<()> {
    let s = hub.get(&manager, &session_id).await?;
    sftp::mkdir(&s, &path).await
}

#[tauri::command]
pub async fn sftp_rename(
    hub: State<'_, Arc<SftpHub>>,
    manager: State<'_, Arc<SessionManager>>,
    session_id: String,
    from: String,
    to: String,
) -> Result<()> {
    let s = hub.get(&manager, &session_id).await?;
    sftp::rename(&s, &from, &to).await
}

#[tauri::command]
pub async fn sftp_remove(
    hub: State<'_, Arc<SftpHub>>,
    manager: State<'_, Arc<SessionManager>>,
    session_id: String,
    paths: Vec<String>,
) -> Result<()> {
    let s = hub.get(&manager, &session_id).await?;
    for p in &paths {
        sftp::remove(&s, p).await?;
    }
    Ok(())
}

#[tauri::command]
pub async fn sftp_chmod(
    hub: State<'_, Arc<SftpHub>>,
    manager: State<'_, Arc<SessionManager>>,
    session_id: String,
    path: String,
    mode: u32,
) -> Result<()> {
    let s = hub.get(&manager, &session_id).await?;
    sftp::chmod(&s, &path, mode).await
}

fn finish_event(r: Result<()>) -> TransferEvent {
    match r {
        Ok(()) => TransferEvent::Done,
        Err(e) if e.code() == Some("transfer.cancelled") => TransferEvent::Cancelled,
        Err(e) => TransferEvent::Failed {
            message: e.to_string(),
        },
    }
}

/// Downloads remote files/folders into `local_dir` (default: the Downloads folder).
#[tauri::command]
pub async fn sftp_download(
    hub: State<'_, Arc<SftpHub>>,
    manager: State<'_, Arc<SessionManager>>,
    session_id: String,
    remote: Vec<String>,
    local_dir: Option<String>,
    on_event: Channel<TransferEvent>,
) -> Result<String> {
    let s = hub.get(&manager, &session_id).await?;
    let dir = local_dir
        .map(PathBuf::from)
        .or_else(dirs::download_dir)
        .or_else(dirs::home_dir)
        .ok_or_else(|| Error::Other("no download folder".into()))?;
    let (id, cancel) = hub.register();
    let hub = hub.inner().clone();
    let tid = id.clone();
    tauri::async_runtime::spawn(async move {
        let emit = |e: TransferEvent| {
            let _ = on_event.send(e);
        };
        let r = async {
            let mut progress = Progress::new(&cancel, &emit);
            progress.conflict =
                transfer::Conflict::from_config(&crate::config::load().sftp.conflict);
            for path in &remote {
                transfer::download(&s, path, &dir, &mut progress).await?;
            }
            Ok(())
        }
        .await;
        emit(finish_event(r));
        hub.finish(&tid);
    });
    Ok(id)
}

#[tauri::command]
pub async fn sftp_upload(
    hub: State<'_, Arc<SftpHub>>,
    manager: State<'_, Arc<SessionManager>>,
    session_id: String,
    local: Vec<String>,
    remote_dir: String,
    on_event: Channel<TransferEvent>,
) -> Result<String> {
    let s = hub.get(&manager, &session_id).await?;
    let (id, cancel) = hub.register();
    let hub = hub.inner().clone();
    let tid = id.clone();
    tauri::async_runtime::spawn(async move {
        let emit = |e: TransferEvent| {
            let _ = on_event.send(e);
        };
        let r = async {
            let mut progress = Progress::new(&cancel, &emit);
            progress.conflict =
                transfer::Conflict::from_config(&crate::config::load().sftp.conflict);
            for path in &local {
                transfer::upload(&s, std::path::Path::new(path), &remote_dir, &mut progress)
                    .await?;
            }
            Ok(())
        }
        .await;
        emit(finish_event(r));
        hub.finish(&tid);
    });
    Ok(id)
}

/// Copies remote files/folders into `remote_dir` on the same server, in the background.
#[tauri::command]
pub async fn sftp_copy(
    hub: State<'_, Arc<SftpHub>>,
    manager: State<'_, Arc<SessionManager>>,
    session_id: String,
    paths: Vec<String>,
    remote_dir: String,
    on_event: Channel<TransferEvent>,
) -> Result<String> {
    let s = hub.get(&manager, &session_id).await?;
    let (id, cancel) = hub.register();
    let hub = hub.inner().clone();
    let tid = id.clone();
    tauri::async_runtime::spawn(async move {
        let emit = |e: TransferEvent| {
            let _ = on_event.send(e);
        };
        let r = async {
            let mut progress = Progress::new(&cancel, &emit);
            progress.conflict =
                transfer::Conflict::from_config(&crate::config::load().sftp.conflict);
            for path in &paths {
                transfer::copy_remote(&s, path, &remote_dir, &mut progress).await?;
            }
            Ok(())
        }
        .await;
        emit(finish_event(r));
        hub.finish(&tid);
    });
    Ok(id)
}

/// The resolved path and whether it is a folder; None when it does not exist.
#[tauri::command]
pub async fn sftp_stat(
    hub: State<'_, Arc<SftpHub>>,
    manager: State<'_, Arc<SessionManager>>,
    session_id: String,
    path: String,
) -> Result<Option<(String, bool)>> {
    let s = hub.get(&manager, &session_id).await?;
    match s.metadata(path.clone()).await {
        Ok(m) => Ok(Some((sftp::realpath(&s, &path).await?, m.is_dir()))),
        Err(_) => Ok(None),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileHead {
    pub text: String,
    pub size: u64,
    pub truncated: bool,
    /// A NUL byte near the start: shown as "binary" instead of text.
    pub binary: bool,
}

/// The start of a file for the viewer (F3).
#[tauri::command]
pub async fn sftp_read(
    hub: State<'_, Arc<SftpHub>>,
    manager: State<'_, Arc<SessionManager>>,
    session_id: String,
    path: String,
    max: Option<usize>,
) -> Result<FileHead> {
    let s = hub.get(&manager, &session_id).await?;
    let (bytes, size, truncated) =
        transfer::read_head(&s, &path, max.unwrap_or(1 << 20).min(8 << 20)).await?;
    let binary = bytes.iter().take(8192).any(|&b| b == 0);
    Ok(FileHead {
        text: if binary {
            String::new()
        } else {
            String::from_utf8_lossy(&bytes).into_owned()
        },
        size,
        truncated,
        binary,
    })
}

#[tauri::command]
pub fn transfer_cancel(hub: State<'_, Arc<SftpHub>>, id: String) {
    if let Some(f) = hub.cancels.lock().unwrap().get(&id) {
        f.store(true, Ordering::Relaxed);
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum EditEvent {
    Opened { local: String },
    Uploaded,
    Failed { message: String },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditTarget {
    pub path: String,
    pub name: String,
}

/// Downloads a file to a temp folder, opens it in the system editor and
/// uploads it back whenever it is saved. Returns an id for `sftp_edit_stop`.
#[tauri::command]
pub async fn sftp_edit(
    app: AppHandle,
    hub: State<'_, Arc<SftpHub>>,
    manager: State<'_, Arc<SessionManager>>,
    session_id: String,
    file: EditTarget,
    on_event: Channel<EditEvent>,
) -> Result<String> {
    let s = hub.get(&manager, &session_id).await?;
    let dir = std::env::temp_dir()
        .join("orbit-edit")
        .join(uuid::Uuid::new_v4().to_string());
    tokio::fs::create_dir_all(&dir).await?;
    // The name comes from a server listing: keep only a plain file name.
    let name = if transfer::safe_name(&file.name) {
        file.name.as_str()
    } else {
        "file"
    };
    let local = dir.join(name);
    let data = s.read(file.path.clone()).await.map_err(sftp::sftp_err)?;
    tokio::fs::write(&local, &data).await?;
    app.opener()
        .open_path(local.to_string_lossy(), None::<&str>)
        .map_err(other)?;
    let _ = on_event.send(EditEvent::Opened {
        local: local.to_string_lossy().into_owned(),
    });

    let (id, stop) = hub.register();
    let remote = file.path;
    tauri::async_runtime::spawn(async move {
        let mtime = |p: &PathBuf| std::fs::metadata(p).and_then(|m| m.modified()).ok();
        let mut last = mtime(&local);
        // Watch for saves for up to 12 hours, or until stopped.
        for _ in 0..(12 * 3600) {
            if stop.load(Ordering::Relaxed) {
                break;
            }
            tokio::time::sleep(Duration::from_secs(1)).await;
            let now = mtime(&local);
            if now.is_some() && now != last {
                last = now;
                let ev = match tokio::fs::read(&local).await {
                    Ok(bytes) => match transfer::overwrite(&s, &remote, &bytes).await {
                        Ok(()) => EditEvent::Uploaded,
                        Err(e) => EditEvent::Failed {
                            message: e.to_string(),
                        },
                    },
                    Err(e) => EditEvent::Failed {
                        message: e.to_string(),
                    },
                };
                if on_event.send(ev).is_err() {
                    break;
                }
            }
        }
    });
    Ok(id)
}

#[tauri::command]
pub fn sftp_edit_stop(hub: State<'_, Arc<SftpHub>>, id: String) {
    transfer_cancel(hub, id);
}

/// Called when an SSH session goes away: its SFTP channel is gone too.
pub fn session_closed(hub: &SftpHub, session_id: &str) {
    hub.forget(session_id);
}

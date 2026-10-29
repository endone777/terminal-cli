use std::sync::Arc;

use serde::Deserialize;
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::State;

use crate::error::Result;
use crate::hosts::import::quick_target;
use crate::hosts::store::HostStore;
use crate::session::ssh::{ShellCallbacks, SshShell};
use crate::session::{SessionEvent, SessionManager};
use crate::ssh::client;
use crate::ssh::config;
use crate::ssh::prompts::{BoxFuture, PromptBroker, PromptRequest, Prompter};
use crate::vault::Vault;

/// Forwards connection questions to the UI over a session's event channel
/// (a terminal's or a VNC view's, hence the sending function).
pub(crate) struct ChannelPrompter {
    pub send: Box<dyn Fn(SessionEvent) -> bool + Send + Sync>,
    pub broker: Arc<PromptBroker>,
}

impl ChannelPrompter {
    fn for_channel(events: Channel<SessionEvent>, broker: Arc<PromptBroker>) -> Self {
        Self {
            send: Box::new(move |e| events.send(e).is_ok()),
            broker,
        }
    }
}

impl Prompter for ChannelPrompter {
    fn ask(&self, request: PromptRequest) -> BoxFuture<'_, Option<String>> {
        let (id, rx) = self.broker.register();
        let sent = (self.send)(SessionEvent::Prompt { id, request });
        Box::pin(async move {
            if !sent {
                return None;
            }
            rx.await.ok().flatten()
        })
    }

    fn status(&self, code: &str, arg: &str) {
        (self.send)(SessionEvent::Status {
            code: code.to_string(),
            arg: arg.to_string(),
        });
    }
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum SshSpawnTarget {
    #[serde(rename_all = "camelCase")]
    Host { host_id: String },
    #[serde(rename_all = "camelCase")]
    Quick {
        destination: String,
        /// From "user:password@host"; used for this login only.
        #[serde(default)]
        password: Option<String>,
    },
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn session_spawn_ssh(
    manager: State<'_, Arc<SessionManager>>,
    hosts: State<'_, Arc<HostStore>>,
    vault: State<'_, Arc<Vault>>,
    broker: State<'_, Arc<PromptBroker>>,
    sftp_hub: State<'_, Arc<super::sftp::SftpHub>>,
    target: SshSpawnTarget,
    cols: u16,
    rows: u16,
    on_data: Channel<InvokeResponseBody>,
    on_event: Channel<SessionEvent>,
) -> Result<String> {
    let prompter = Arc::new(ChannelPrompter::for_channel(
        on_event.clone(),
        broker.inner().clone(),
    ));
    let (target, host_id) = resolve_target(target, &hosts, &vault, prompter.as_ref()).await?;
    let conn = client::connect(&target, prompter).await?;
    if let Some(id) = &host_id {
        hosts.touch(id);
    }
    open_shell(manager, sftp_hub, conn, cols, rows, on_data, on_event).await
}

/// A saved host (unlocking the vault for its secrets) or a typed destination.
pub(crate) async fn resolve_target(
    target: SshSpawnTarget,
    hosts: &HostStore,
    vault: &Arc<Vault>,
    prompter: &ChannelPrompter,
) -> Result<(client::Target, Option<String>)> {
    Ok(match target {
        SshSpawnTarget::Host { host_id } => {
            if hosts.uses_secrets(&host_id)? {
                unlock_vault(vault.clone(), prompter).await?;
            }
            (hosts.target(&host_id, vault)?, Some(host_id))
        }
        SshSpawnTarget::Quick {
            destination,
            password,
        } => {
            let entries = config::default_path()
                .map(|p| config::load(&p))
                .unwrap_or_default();
            let mut t = quick_target(&destination, &entries)?;
            if password.is_some() {
                t.creds.password = password;
            }
            (t, None)
        }
    })
}

async fn open_shell(
    manager: State<'_, Arc<SessionManager>>,
    sftp_hub: State<'_, Arc<super::sftp::SftpHub>>,
    conn: client::Connection,
    cols: u16,
    rows: u16,
    on_data: Channel<InvokeResponseBody>,
    on_event: Channel<SessionEvent>,
) -> Result<String> {
    // Reserved first: the shell may exit before `insert` below.
    let id = manager.reserve();
    let mgr = manager.inner().clone();
    let hub = sftp_hub.inner().clone();
    let exit_id = id.clone();
    let latency_events = on_event.clone();
    let shell = SshShell::open(
        conn,
        cols,
        rows,
        ShellCallbacks {
            on_data: Box::new(move |bytes| {
                let _ = on_data.send(InvokeResponseBody::Raw(bytes));
            }),
            on_latency: Box::new(move |ms| {
                let _ = latency_events.send(SessionEvent::Latency { ms });
            }),
            on_exit: Box::new(move |code, reason| {
                mgr.finish(&exit_id);
                super::sftp::session_closed(&hub, &exit_id);
                let _ = on_event.send(SessionEvent::Exit { code, reason });
            }),
        },
    )
    .await
    .inspect_err(|_| manager.cancel(&id))?;
    // False if it already exited; the exit event has been sent either way.
    manager.insert(id.clone(), Box::new(shell));
    Ok(id)
}

/// Asks for the master password if the vault is locked. Skipping is allowed:
/// the connection then asks for the host's password instead.
pub(crate) async fn unlock_vault(vault: Arc<Vault>, prompter: &ChannelPrompter) -> Result<()> {
    let status = vault.status();
    if !status.exists || status.unlocked {
        return Ok(());
    }
    for attempt in 0..3 {
        let Some(password) = prompter
            .ask(PromptRequest::MasterPassword { attempt })
            .await
        else {
            return Ok(());
        };
        let v = vault.clone();
        // Argon2 takes a noticeable moment; keep it off the async workers.
        let res = tokio::task::spawn_blocking(move || v.unlock(&password))
            .await
            .map_err(crate::error::other)?;
        match res {
            Ok(()) => return Ok(()),
            Err(e) if e.code() == Some("vault.wrong_password") => continue,
            Err(e) => return Err(e),
        }
    }
    Ok(())
}

#[tauri::command]
pub fn ssh_prompt_reply(broker: State<'_, Arc<PromptBroker>>, id: String, value: Option<String>) {
    broker.reply(&id, value);
}

/// Aliases from ~/.ssh/config, for Quick Connect suggestions.
#[tauri::command]
pub fn ssh_config_aliases() -> Vec<String> {
    config::default_path()
        .map(|p| config::load(&p))
        .unwrap_or_default()
        .into_iter()
        .map(|h| h.alias)
        .collect()
}

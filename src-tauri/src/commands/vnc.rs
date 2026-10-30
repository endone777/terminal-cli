//! Commands for VNC views: connect (directly or through an SSH tunnel), input, close.

use std::sync::Arc;

use serde::{Deserialize, Serialize};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::State;

use super::ssh::{resolve_target, unlock_vault, ChannelPrompter, SshSpawnTarget};
use crate::error::Result;
use crate::hosts::secrets::{self, SecretKind};
use crate::hosts::store::HostStore;
use crate::session::SessionEvent;
use crate::ssh::client;
use crate::ssh::prompts::{PromptBroker, PromptRequest};
use crate::vault::Vault;
use crate::vnc::rfb;
use crate::vnc::session::{Callbacks, Event, VncHub, VncSession};

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum VncTarget {
    Direct {
        host: String,
        port: u16,
    },
    /// The VNC server as seen from an SSH host (often 127.0.0.1:5900 there).
    #[serde(rename_all = "camelCase")]
    Tunnel {
        ssh: SshSpawnTarget,
        host: String,
        port: u16,
    },
    /// A saved VNC host: its address and saved password; through its SSH
    /// host (the jump host field) when it has one.
    #[serde(rename_all = "camelCase")]
    Host {
        host_id: String,
    },
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum VncEvent {
    Bell,
    Clipboard {
        text: String,
    },
    Closed {
        reason: Option<String>,
    },
    /// SSH questions while opening a tunnel (same shape as the terminal's).
    Status {
        code: String,
        arg: String,
    },
    Prompt {
        id: String,
        request: PromptRequest,
    },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VncOpened {
    pub id: String,
    pub width: u16,
    pub height: u16,
    pub name: String,
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn vnc_connect(
    hub: State<'_, Arc<VncHub>>,
    hosts: State<'_, Arc<HostStore>>,
    vault: State<'_, Arc<Vault>>,
    broker: State<'_, Arc<PromptBroker>>,
    target: VncTarget,
    password: Option<String>,
    on_frame: Channel<InvokeResponseBody>,
    on_event: Channel<VncEvent>,
) -> Result<VncOpened> {
    let id = uuid::Uuid::new_v4().to_string();
    let hub_close = hub.inner().clone();
    let close_id = id.clone();
    let events = on_event.clone();
    let cb = Callbacks {
        on_frame: Box::new(move |bytes| {
            let _ = on_frame.send(InvokeResponseBody::Raw(bytes));
        }),
        on_event: Box::new(move |e| {
            let msg = match e {
                Event::Bell => VncEvent::Bell,
                Event::Clipboard(text) => VncEvent::Clipboard { text },
                Event::Closed(reason) => {
                    hub_close.remove(&close_id);
                    VncEvent::Closed { reason }
                }
            };
            let _ = events.send(msg);
        }),
    };
    let ev = on_event.clone();
    let prompter = Arc::new(ChannelPrompter {
        send: Box::new(move |e| {
            let mapped = match e {
                SessionEvent::Prompt { id, request } => VncEvent::Prompt { id, request },
                SessionEvent::Status { code, arg } => VncEvent::Status { code, arg },
                _ => return true,
            };
            ev.send(mapped).is_ok()
        }),
        broker: broker.inner().clone(),
    });

    // A saved host becomes a direct or tunnel target, with its saved password.
    let mut password = password.filter(|p| !p.is_empty());
    let target = match target {
        VncTarget::Host { host_id } => {
            let h = hosts.effective(hosts.get(&host_id)?)?;
            hosts.touch(&host_id);
            if password.is_none() && h.password_saved {
                unlock_vault(vault.inner().clone(), prompter.as_ref()).await?;
                password = secrets::get(&vault, &host_id, SecretKind::Password);
            }
            match h.jump_host_id {
                Some(via) => VncTarget::Tunnel {
                    ssh: SshSpawnTarget::Host { host_id: via },
                    host: h.host,
                    port: h.port,
                },
                None => VncTarget::Direct {
                    host: h.host,
                    port: h.port,
                },
            }
        }
        other => other,
    };
    let password = password.as_deref();

    let (session, init) = match target {
        VncTarget::Direct { host, port } => {
            let stream = tokio::time::timeout(
                std::time::Duration::from_secs(15),
                tokio::net::TcpStream::connect((host.as_str(), port)),
            )
            .await
            .map_err(|_| {
                crate::error::Error::coded_arg(
                    "vnc.timeout",
                    format!("{host}:{port}"),
                    "connection timed out",
                )
            })??;
            let _ = stream.set_nodelay(true);
            VncSession::start(stream, password, cb, None).await?
        }
        VncTarget::Tunnel { ssh, host, port } => {
            let (target, host_id) =
                resolve_target(ssh, &hosts, vault.inner(), prompter.as_ref()).await?;
            let conn = client::connect(&target, prompter).await?;
            if let Some(h) = &host_id {
                hosts.touch(h);
            }
            let channel = conn
                .handle
                .channel_open_direct_tcpip(host.clone(), port as u32, "127.0.0.1", 0)
                .await
                .map_err(|e| {
                    crate::error::Error::coded_arg(
                        "vnc.tunnel_failed",
                        format!("{host}:{port}"),
                        e.to_string(),
                    )
                })?;
            VncSession::start(channel.into_stream(), password, cb, Some(Box::new(conn))).await?
        }
        VncTarget::Host { .. } => unreachable!("resolved above"),
    };
    hub.insert(id.clone(), session);
    Ok(VncOpened {
        id,
        width: init.width,
        height: init.height,
        name: init.name,
    })
}

#[tauri::command]
pub fn vnc_key(hub: State<'_, Arc<VncHub>>, id: String, keysym: u32, down: bool) {
    hub.send(&id, rfb::key_event(down, keysym));
}

#[tauri::command]
pub fn vnc_pointer(hub: State<'_, Arc<VncHub>>, id: String, buttons: u8, x: u16, y: u16) {
    hub.send(&id, rfb::pointer_event(buttons, x, y));
}

#[tauri::command]
pub fn vnc_clipboard(hub: State<'_, Arc<VncHub>>, id: String, text: String) {
    hub.send(&id, rfb::cut_text(&text));
}

/// Asks for the whole screen again (after the view lost frames, e.g. on resize).
#[tauri::command]
pub fn vnc_refresh(hub: State<'_, Arc<VncHub>>, id: String, width: u16, height: u16) {
    hub.send(&id, rfb::update_request(false, 0, 0, width, height));
}

#[tauri::command]
pub fn vnc_close(hub: State<'_, Arc<VncHub>>, id: String) {
    hub.remove(&id);
}

/// Takes the whole keyboard for the window while a VNC view has the keys,
/// so Alt+F4, Alt+Tab, Super… reach the remote desktop instead of the window
/// manager (on Wayland the compositor may ask the user first). Linux only:
/// elsewhere the system keeps its shortcuts.
#[tauri::command]
pub fn keyboard_grab(window: tauri::WebviewWindow, on: bool) -> Result<()> {
    #[cfg(target_os = "linux")]
    {
        let w = window.clone();
        window
            .run_on_main_thread(move || grab_keyboard(&w, on))
            .map_err(crate::error::other)?;
    }
    #[cfg(not(target_os = "linux"))]
    let _ = (window, on);
    Ok(())
}

#[cfg(target_os = "linux")]
fn grab_keyboard(window: &tauri::WebviewWindow, on: bool) {
    use gtk::prelude::*;
    let Some(gdk_window) = window.gtk_window().ok().and_then(|w| w.window()) else {
        return;
    };
    let Some(seat) = gdk_window.display().default_seat() else {
        return;
    };
    if !on {
        seat.ungrab();
        return;
    }
    let status = seat.grab(
        &gdk_window,
        gtk::gdk::SeatCapabilities::KEYBOARD,
        false,
        None,
        None,
        None,
    );
    if status != gtk::gdk::GrabStatus::Success {
        log::warn!("keyboard grab failed: {status:?}");
    }
}

//! Interactive shell over an SSH channel.

use std::sync::Arc;
use std::time::{Duration, Instant};

use russh::{ChannelMsg, Disconnect};
use tokio::sync::mpsc;

use super::Session;
use crate::error::{other, Result};
use crate::ssh::client::Connection;

const PING_EVERY: Duration = Duration::from_secs(5);

enum Cmd {
    Data(Vec<u8>),
    Resize(u16, u16),
    Close,
}

pub struct SshShell {
    tx: mpsc::UnboundedSender<Cmd>,
    conn: Arc<Connection>,
}

pub struct ShellCallbacks {
    pub on_data: Box<dyn Fn(Vec<u8>) + Send + Sync>,
    pub on_latency: Box<dyn Fn(u32) + Send + Sync>,
    /// Fires once with the exit code and, for abnormal ends, a reason.
    pub on_exit: Box<dyn FnOnce(Option<u32>, Option<String>) + Send>,
}

impl SshShell {
    pub async fn open(conn: Connection, cols: u16, rows: u16, cb: ShellCallbacks) -> Result<Self> {
        let mut channel = conn.handle.channel_open_session().await.map_err(other)?;
        channel
            .request_pty(false, "xterm-256color", cols.into(), rows.into(), 0, 0, &[])
            .await
            .map_err(other)?;
        channel.request_shell(true).await.map_err(other)?;

        let conn = Arc::new(conn);
        let shell_conn = conn.clone();
        let (tx, mut rx) = mpsc::unbounded_channel::<Cmd>();

        // Latency probe on its own task so it never delays terminal I/O.
        let ping_conn = conn.clone();
        let on_latency = cb.on_latency;
        let pinger = tokio::spawn(async move {
            let mut tick = tokio::time::interval(PING_EVERY);
            loop {
                tick.tick().await;
                let start = Instant::now();
                match tokio::time::timeout(Duration::from_secs(10), ping_conn.handle.send_ping())
                    .await
                {
                    Ok(Ok(())) => {
                        on_latency(start.elapsed().as_millis().min(u32::MAX as u128) as u32)
                    }
                    _ if ping_conn.handle.is_closed() => break,
                    _ => {}
                }
            }
        });

        let on_data = cb.on_data;
        let on_exit = cb.on_exit;
        tokio::spawn(async move {
            let mut code: Option<u32> = None;
            let mut reason: Option<String> = None;
            let mut closed_by_us = false;
            loop {
                tokio::select! {
                    cmd = rx.recv() => match cmd {
                        Some(Cmd::Data(d)) => {
                            if channel.data_bytes(d).await.is_err() {
                                break;
                            }
                        }
                        Some(Cmd::Resize(c, r)) => {
                            let _ = channel.window_change(c.into(), r.into(), 0, 0).await;
                        }
                        Some(Cmd::Close) | None => {
                            closed_by_us = true;
                            let _ = channel.close().await;
                            break;
                        }
                    },
                    msg = channel.wait() => match msg {
                        Some(ChannelMsg::Data { data }) => on_data(data.to_vec()),
                        Some(ChannelMsg::ExtendedData { data, .. }) => on_data(data.to_vec()),
                        Some(ChannelMsg::ExitStatus { exit_status }) => code = Some(exit_status),
                        Some(ChannelMsg::ExitSignal { signal_name, error_message, .. }) => {
                            reason = Some(if error_message.is_empty() {
                                format!("killed by signal {signal_name:?}")
                            } else {
                                error_message
                            });
                        }
                        Some(ChannelMsg::Close) | None => break,
                        Some(_) => {}
                    },
                }
            }
            pinger.abort();
            if code.is_none() && reason.is_none() && !closed_by_us {
                reason = Some(if conn.handle.is_closed() {
                    "connection lost".into()
                } else {
                    "channel closed".into()
                });
            }
            let _ = conn
                .handle
                .disconnect(Disconnect::ByApplication, "", "en")
                .await;
            on_exit(code, reason);
        });

        Ok(Self {
            tx,
            conn: shell_conn,
        })
    }
}

impl Session for SshShell {
    fn write(&mut self, data: &[u8]) -> Result<()> {
        self.tx
            .send(Cmd::Data(data.to_vec()))
            .map_err(|_| other("session closed"))
    }

    fn resize(&mut self, cols: u16, rows: u16) -> Result<()> {
        self.tx
            .send(Cmd::Resize(cols, rows))
            .map_err(|_| other("session closed"))
    }

    fn kill(&mut self) -> Result<()> {
        let _ = self.tx.send(Cmd::Close);
        Ok(())
    }

    fn ssh_connection(&self) -> Option<Arc<Connection>> {
        Some(self.conn.clone())
    }
}

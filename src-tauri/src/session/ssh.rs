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
        let channel = conn.handle.channel_open_session().await.map_err(other)?;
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

        // Input goes out on its own task: a write waiting for the server's
        // window must not stop output from being read. (If it did, a large
        // paste echoed back would fill russh's channel buffer, stall the
        // connection, and the window update the write waits for would never
        // be read.)
        let (mut reader, writer) = channel.split();
        let (closed_tx, mut closed_rx) = tokio::sync::oneshot::channel::<bool>();
        let input = tokio::spawn(async move {
            // True when we closed the channel, false when sending failed.
            let by_us = loop {
                match rx.recv().await {
                    Some(Cmd::Data(d)) => {
                        if writer.data_bytes(d).await.is_err() {
                            break false;
                        }
                    }
                    Some(Cmd::Resize(c, r)) => {
                        let _ = writer.window_change(c.into(), r.into(), 0, 0).await;
                    }
                    Some(Cmd::Close) | None => {
                        let _ = writer.close().await;
                        break true;
                    }
                }
            };
            let _ = closed_tx.send(by_us);
        });

        let on_data = cb.on_data;
        let on_exit = cb.on_exit;
        tokio::spawn(async move {
            let mut code: Option<u32> = None;
            let mut reason: Option<String> = None;
            let mut closed_by_us = false;
            loop {
                tokio::select! {
                    by_us = &mut closed_rx => {
                        closed_by_us = by_us.unwrap_or(false);
                        break;
                    }
                    msg = reader.wait() => match msg {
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
            input.abort();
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

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use super::*;
    use crate::session::Session;
    use crate::ssh::auth::{AuthMethod, Credentials};
    use crate::ssh::client::{connect, Target};
    use crate::ssh::prompts::{PromptRequest, ScriptedPrompter};
    use crate::ssh::test_server as ts;

    #[tokio::test(flavor = "multi_thread")]
    async fn large_paste_keeps_output_flowing() {
        let srv = ts::start(1, None).await;
        let target = Target {
            host: "127.0.0.1".into(),
            port: srv.port,
            user: ts::USER.into(),
            creds: Credentials {
                method: AuthMethod::Password,
                password: Some(ts::PASSWORD.into()),
                ..Default::default()
            },
            jumps: vec![],
            known_hosts: Some(ts::temp_dir().join("kh")),
        };
        let p = Arc::new(ScriptedPrompter {
            answer: Box::new(|r| {
                matches!(r, PromptRequest::HostKeyUnknown { .. }).then(|| "save".into())
            }),
        });
        let conn = connect(&target, p).await.unwrap();

        let (data_tx, mut data_rx) = mpsc::unbounded_channel::<Vec<u8>>();
        let mut shell = SshShell::open(
            conn,
            80,
            24,
            ShellCallbacks {
                on_data: Box::new(move |b| {
                    let _ = data_tx.send(b);
                }),
                on_latency: Box::new(|_| {}),
                on_exit: Box::new(|_, _| {}),
            },
        )
        .await
        .unwrap();

        // The server echoes everything back: far more than the channel
        // windows and russh's buffers hold, so reading must go on while
        // the writes wait for window space.
        let chunk = vec![b'x'; 32 * 1024];
        let total = 256 * chunk.len();
        let start = Instant::now();
        for _ in 0..256 {
            shell.write(&chunk).unwrap();
        }
        assert!(start.elapsed() < Duration::from_secs(1), "write blocked");
        let mut seen = 0usize;
        tokio::time::timeout(Duration::from_secs(30), async {
            while seen < total {
                let b = data_rx.recv().await.expect("shell ended");
                seen += b.iter().filter(|&&c| c == b'x').count();
            }
        })
        .await
        .unwrap_or_else(|_| panic!("echo stalled at {seen} of {total}"));
        shell.kill().unwrap();
    }
}

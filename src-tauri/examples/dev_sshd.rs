//! Tiny SSH server for trying Orbit's SSH features locally. NOT for real use.
//!
//!   cargo run --example dev_sshd            # listens on 127.0.0.1:2222
//!
//! Logins: `dev` / `dev` (password) or `otp` with code 123456 (keyboard-interactive).
//! Each session gets a real login shell in a PTY. The host key is fixed, so
//! the fingerprint stays the same across restarts.

use std::borrow::Cow;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::{Arc, Mutex};

use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use russh::keys::ssh_key::private::Ed25519Keypair;
use russh::keys::PrivateKey;
use russh::server::{self, Auth, ChannelOpenHandle, Msg, Response, Server as _, Session};
use russh::{Channel, ChannelId};

#[path = "../src/sftp/fs_server.rs"]
mod fs_server;

struct Pty {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
}

#[derive(Clone, Default)]
struct Dev {
    sizes: Arc<Mutex<HashMap<ChannelId, (u16, u16)>>>,
    ptys: Arc<Mutex<HashMap<ChannelId, Pty>>>,
    channels: Arc<Mutex<HashMap<ChannelId, Channel<Msg>>>>,
}

impl server::Server for Dev {
    type Handler = Self;
    fn new_client(&mut self, addr: Option<std::net::SocketAddr>) -> Self {
        println!("client connected: {addr:?}");
        Dev::default()
    }
}

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize {
        rows: rows.max(1),
        cols: cols.max(1),
        pixel_width: 0,
        pixel_height: 0,
    }
}

impl server::Handler for Dev {
    type Error = russh::Error;

    async fn auth_password(&mut self, user: &str, password: &str) -> Result<Auth, Self::Error> {
        Ok(if user == "dev" && password == "dev" {
            Auth::Accept
        } else {
            Auth::reject()
        })
    }

    async fn auth_keyboard_interactive<'a>(
        &'a mut self,
        user: &str,
        _submethods: &str,
        response: Option<Response<'a>>,
    ) -> Result<Auth, Self::Error> {
        if user != "otp" {
            return Ok(Auth::reject());
        }
        Ok(match response {
            None => Auth::Partial {
                name: Cow::Borrowed("Two-factor authentication"),
                instructions: Cow::Borrowed("Enter the code from your authenticator app"),
                prompts: Cow::Owned(vec![(Cow::Borrowed("Code: "), true)]),
            },
            Some(mut r) => match r.next() {
                Some(code) if &code[..] == b"123456" => Auth::Accept,
                _ => Auth::reject(),
            },
        })
    }

    async fn channel_open_session(
        &mut self,
        channel: Channel<Msg>,
        reply: ChannelOpenHandle,
        _session: &mut Session,
    ) -> Result<(), Self::Error> {
        self.channels.lock().unwrap().insert(channel.id(), channel);
        reply.accept().await;
        Ok(())
    }

    /// SFTP, served from the local filesystem.
    async fn subsystem_request(
        &mut self,
        channel_id: ChannelId,
        name: &str,
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        let channel = self.channels.lock().unwrap().remove(&channel_id);
        match (name, channel) {
            ("sftp", Some(channel)) => {
                session.channel_success(channel_id)?;
                tokio::spawn(russh_sftp::server::run(
                    channel.into_stream(),
                    fs_server::FsSftp::default(),
                ));
            }
            _ => session.channel_failure(channel_id)?,
        }
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    async fn pty_request(
        &mut self,
        channel: ChannelId,
        _term: &str,
        cols: u32,
        rows: u32,
        _pw: u32,
        _ph: u32,
        _modes: &[(russh::Pty, u32)],
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        self.sizes
            .lock()
            .unwrap()
            .insert(channel, (cols as u16, rows as u16));
        session.channel_success(channel)?;
        Ok(())
    }

    async fn shell_request(
        &mut self,
        channel: ChannelId,
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        let (cols, rows) = self
            .sizes
            .lock()
            .unwrap()
            .get(&channel)
            .copied()
            .unwrap_or((80, 24));
        let pair = native_pty_system()
            .openpty(size(cols, rows))
            .expect("openpty");
        let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/bash".into());
        let mut cmd = CommandBuilder::new(shell);
        cmd.arg("-l");
        cmd.env("TERM", "xterm-256color");
        if let Some(home) = dirs::home_dir() {
            cmd.cwd(home);
        }
        let mut child = pair.slave.spawn_command(cmd).expect("spawn shell");
        drop(pair.slave);
        let mut reader = pair.master.try_clone_reader().unwrap();
        let writer = pair.master.take_writer().unwrap();
        self.ptys.lock().unwrap().insert(
            channel,
            Pty {
                master: pair.master,
                writer,
            },
        );

        // PTY output -> SSH channel; when the shell exits, report its status.
        let handle = session.handle();
        let rt = tokio::runtime::Handle::current();
        std::thread::spawn(move || {
            let mut buf = [0u8; 32 * 1024];
            while let Ok(n) = reader.read(&mut buf) {
                if n == 0
                    || rt
                        .block_on(handle.data(channel, buf[..n].to_vec()))
                        .is_err()
                {
                    break;
                }
            }
            let code = child.wait().map(|s| s.exit_code()).unwrap_or(1);
            rt.block_on(async {
                let _ = handle.exit_status_request(channel, code).await;
                let _ = handle.eof(channel).await;
                let _ = handle.close(channel).await;
            });
        });
        session.channel_success(channel)?;
        Ok(())
    }

    /// Non-interactive commands (used by Orbit's remote metrics).
    async fn exec_request(
        &mut self,
        channel: ChannelId,
        data: &[u8],
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        let cmd = String::from_utf8_lossy(data).into_owned();
        let handle = session.handle();
        session.channel_success(channel)?;
        tokio::spawn(async move {
            use tokio::io::AsyncReadExt;
            let Ok(mut child) = tokio::process::Command::new("sh")
                .arg("-c")
                .arg(&cmd)
                .stdout(std::process::Stdio::piped())
                .kill_on_drop(true)
                .spawn()
            else {
                return;
            };
            let mut out = child.stdout.take().unwrap();
            let mut buf = vec![0u8; 16 * 1024];
            while let Ok(n) = out.read(&mut buf).await {
                if n == 0 || handle.data(channel, buf[..n].to_vec()).await.is_err() {
                    break;
                }
            }
            let code = child.wait().await.ok().and_then(|s| s.code()).unwrap_or(1) as u32;
            let _ = handle.exit_status_request(channel, code).await;
            let _ = handle.close(channel).await;
        });
        Ok(())
    }

    async fn data(
        &mut self,
        channel: ChannelId,
        data: &[u8],
        _session: &mut Session,
    ) -> Result<(), Self::Error> {
        if let Some(p) = self.ptys.lock().unwrap().get_mut(&channel) {
            let _ = p.writer.write_all(data);
        }
        Ok(())
    }

    async fn window_change_request(
        &mut self,
        channel: ChannelId,
        cols: u32,
        rows: u32,
        _pw: u32,
        _ph: u32,
        _session: &mut Session,
    ) -> Result<(), Self::Error> {
        if let Some(p) = self.ptys.lock().unwrap().get(&channel) {
            let _ = p.master.resize(size(cols as u16, rows as u16));
        }
        Ok(())
    }
}

#[tokio::main]
async fn main() {
    let port: u16 = std::env::args()
        .nth(1)
        .and_then(|p| p.parse().ok())
        .unwrap_or(2222);
    let key = PrivateKey::from(Ed25519Keypair::from_seed(&[42; 32]));
    println!(
        "dev sshd on 127.0.0.1:{port}  host key {}",
        key.public_key().fingerprint(russh::keys::HashAlg::Sha256)
    );
    println!("logins: dev/dev (password), otp (code 123456)");
    let config = Arc::new(server::Config {
        keys: vec![key],
        auth_rejection_time: std::time::Duration::from_millis(300),
        auth_rejection_time_initial: Some(std::time::Duration::from_millis(0)),
        ..Default::default()
    });
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", port))
        .await
        .expect("bind");
    Dev::default()
        .run_on_socket(config, &listener)
        .await
        .expect("server");
}

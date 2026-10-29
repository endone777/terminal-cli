//! In-process SSH server used by the client tests.

use std::borrow::Cow;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use russh::keys::ssh_key::private::Ed25519Keypair;
use russh::keys::{PrivateKey, PublicKey};
use russh::server::{self, Auth, ChannelOpenHandle, Msg, Response, Server as _, Session};
use russh::{Channel, ChannelId};
use tokio::net::{TcpListener, TcpStream};

pub const USER: &str = "alice";
pub const PASSWORD: &str = "secret";
pub const OTP_USER: &str = "otp";
pub const OTP_CODE: &str = "123456";

pub fn key_from_seed(seed: u8) -> PrivateKey {
    PrivateKey::from(Ed25519Keypair::from_seed(&[seed; 32]))
}

/// Stdin of running exec commands, by channel (None closes it).
type ExecStdin = Arc<
    Mutex<
        std::collections::HashMap<ChannelId, tokio::sync::mpsc::UnboundedSender<Option<Vec<u8>>>>,
    >,
>;

#[derive(Clone)]
struct Srv {
    allowed_key: Option<PublicKey>,
    size: Arc<Mutex<(u32, u32)>>,
    /// Records direct-tcpip targets, to verify jump-host usage.
    forwarded: Arc<Mutex<Vec<String>>>,
    /// Session channels (forwarded channels must not be echoed into).
    sessions: Arc<Mutex<Vec<ChannelId>>>,
    channels: Arc<Mutex<std::collections::HashMap<ChannelId, Channel<Msg>>>>,
    /// Stdin of running exec commands (None closes it on EOF).
    exec_stdin: ExecStdin,
    /// Channels the client closed, to verify nothing is left open.
    closed: Arc<Mutex<Vec<ChannelId>>>,
}

impl server::Server for Srv {
    type Handler = Self;
    fn new_client(&mut self, _: Option<std::net::SocketAddr>) -> Self {
        self.clone()
    }
}

impl server::Handler for Srv {
    type Error = russh::Error;

    async fn auth_password(&mut self, user: &str, password: &str) -> Result<Auth, Self::Error> {
        Ok(if user == USER && password == PASSWORD {
            Auth::Accept
        } else {
            Auth::reject()
        })
    }

    async fn auth_publickey(&mut self, user: &str, key: &PublicKey) -> Result<Auth, Self::Error> {
        Ok(if user == USER && self.allowed_key.as_ref() == Some(key) {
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
        if user != OTP_USER {
            return Ok(Auth::reject());
        }
        match response {
            None => Ok(Auth::Partial {
                name: Cow::Borrowed("2FA"),
                instructions: Cow::Borrowed("Enter the code"),
                prompts: Cow::Owned(vec![(Cow::Borrowed("Verification code: "), true)]),
            }),
            Some(mut r) => Ok(match r.next() {
                Some(code) if &code[..] == OTP_CODE.as_bytes() => Auth::Accept,
                _ => Auth::reject(),
            }),
        }
    }

    async fn subsystem_request(
        &mut self,
        channel_id: ChannelId,
        name: &str,
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        let channel = self.channels.lock().unwrap().remove(&channel_id);
        // From now on the channel carries SFTP packets, not shell input to echo.
        self.sessions.lock().unwrap().retain(|c| *c != channel_id);
        match (name, channel) {
            ("sftp", Some(channel)) => {
                session.channel_success(channel_id)?;
                tokio::spawn(russh_sftp::server::run(
                    channel.into_stream(),
                    crate::sftp::fs_server::FsSftp::default(),
                ));
            }
            _ => session.channel_failure(channel_id)?,
        }
        Ok(())
    }

    async fn channel_open_session(
        &mut self,
        channel: Channel<Msg>,
        reply: ChannelOpenHandle,
        _session: &mut Session,
    ) -> Result<(), Self::Error> {
        self.sessions.lock().unwrap().push(channel.id());
        // Kept for subsystems (SFTP), which need the channel object itself.
        self.channels.lock().unwrap().insert(channel.id(), channel);
        reply.accept().await;
        Ok(())
    }

    async fn channel_open_direct_tcpip(
        &mut self,
        channel: Channel<Msg>,
        host: &str,
        port: u32,
        _orig: &str,
        _orig_port: u32,
        reply: ChannelOpenHandle,
        _session: &mut Session,
    ) -> Result<(), Self::Error> {
        let addr = format!("{host}:{port}");
        self.forwarded.lock().unwrap().push(addr.clone());
        let Ok(mut tcp) = TcpStream::connect(&addr).await else {
            return Ok(());
        };
        reply.accept().await;
        tokio::spawn(async move {
            let mut stream = channel.into_stream();
            let _ = tokio::io::copy_bidirectional(&mut stream, &mut tcp).await;
        });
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
        *self.size.lock().unwrap() = (cols, rows);
        session.channel_success(channel)?;
        Ok(())
    }

    async fn shell_request(
        &mut self,
        channel: ChannelId,
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        session.channel_success(channel)?;
        session.data(channel, &b"welcome\r\n$ "[..])?;
        Ok(())
    }

    async fn window_change_request(
        &mut self,
        _channel: ChannelId,
        cols: u32,
        rows: u32,
        _pw: u32,
        _ph: u32,
        _session: &mut Session,
    ) -> Result<(), Self::Error> {
        *self.size.lock().unwrap() = (cols, rows);
        Ok(())
    }

    /// Runs the command with the local `sh`, so remote features can be tested end to end.
    async fn exec_request(
        &mut self,
        channel: ChannelId,
        data: &[u8],
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        let cmd = String::from_utf8_lossy(data).into_owned();
        let handle = session.handle();
        session.channel_success(channel)?;
        // Not a shell: its data is stdin, not something to echo.
        self.sessions.lock().unwrap().retain(|c| *c != channel);
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<Option<Vec<u8>>>();
        self.exec_stdin.lock().unwrap().insert(channel, tx);
        tokio::spawn(async move {
            use tokio::io::{AsyncReadExt, AsyncWriteExt};
            let Ok(mut child) = tokio::process::Command::new("sh")
                .arg("-c")
                .arg(&cmd)
                .stdin(std::process::Stdio::piped())
                .stdout(std::process::Stdio::piped())
                .stderr(std::process::Stdio::piped())
                .kill_on_drop(true)
                .spawn()
            else {
                return;
            };
            let mut stdin = child.stdin.take();
            tokio::spawn(async move {
                while let Some(chunk) = rx.recv().await {
                    match (chunk, stdin.as_mut()) {
                        (Some(b), Some(w)) => {
                            if w.write_all(&b).await.is_err() {
                                break;
                            }
                        }
                        _ => {
                            stdin = None;
                            break;
                        }
                    }
                }
                drop(stdin);
            });
            let mut out = child.stdout.take().unwrap();
            let mut err = child.stderr.take().unwrap();
            let h2 = handle.clone();
            let errors = tokio::spawn(async move {
                let mut buf = vec![0u8; 16 * 1024];
                while let Ok(n) = err.read(&mut buf).await {
                    if n == 0
                        || h2
                            .extended_data(channel, 1, buf[..n].to_vec())
                            .await
                            .is_err()
                    {
                        break;
                    }
                }
            });
            let mut buf = vec![0u8; 16 * 1024];
            while let Ok(n) = out.read(&mut buf).await {
                if n == 0 || handle.data(channel, buf[..n].to_vec()).await.is_err() {
                    break;
                }
            }
            let _ = errors.await;
            let code = child
                .wait()
                .await
                .ok()
                .and_then(|s| s.code())
                .unwrap_or(255) as u32;
            let _ = handle.exit_status_request(channel, code).await;
            let _ = handle.eof(channel).await;
            let _ = handle.close(channel).await;
        });
        Ok(())
    }

    async fn channel_close(
        &mut self,
        channel: ChannelId,
        _session: &mut Session,
    ) -> Result<(), Self::Error> {
        self.closed.lock().unwrap().push(channel);
        Ok(())
    }

    async fn channel_eof(
        &mut self,
        channel: ChannelId,
        _session: &mut Session,
    ) -> Result<(), Self::Error> {
        if let Some(tx) = self.exec_stdin.lock().unwrap().remove(&channel) {
            let _ = tx.send(None);
        }
        Ok(())
    }

    async fn data(
        &mut self,
        channel: ChannelId,
        data: &[u8],
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        if let Some(tx) = self.exec_stdin.lock().unwrap().get(&channel) {
            let _ = tx.send(Some(data.to_vec()));
            return Ok(());
        }
        if !self.sessions.lock().unwrap().contains(&channel) {
            return Ok(());
        }
        let text = String::from_utf8_lossy(data);
        if text.trim() == "exit" {
            session.exit_status_request(channel, 7)?;
            session.eof(channel)?;
            session.close(channel)?;
        } else if text.trim() == "size?" {
            let (c, r) = *self.size.lock().unwrap();
            session.data(channel, format!("size={c}x{r}\r\n").into_bytes())?;
        } else {
            session.data(channel, format!("echo:{text}").into_bytes())?;
        }
        Ok(())
    }
}

pub struct TestServer {
    pub port: u16,
    pub host_key: PublicKey,
    pub forwarded: Arc<Mutex<Vec<String>>>,
    pub closed: Arc<Mutex<Vec<ChannelId>>>,
}

pub async fn start(host_key_seed: u8, allowed_key: Option<PublicKey>) -> TestServer {
    let host_key = key_from_seed(host_key_seed);
    let public = host_key.public_key().clone();
    let config = Arc::new(server::Config {
        keys: vec![host_key],
        auth_rejection_time: std::time::Duration::from_millis(1),
        auth_rejection_time_initial: Some(std::time::Duration::from_millis(0)),
        // Session channels are kept (for subsystems) but never read here:
        // room enough that their queues do not stall the server in bulk tests.
        channel_buffer_size: 4096,
        ..Default::default()
    });
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let forwarded = Arc::new(Mutex::new(Vec::new()));
    let closed: Arc<Mutex<Vec<ChannelId>>> = Arc::default();
    let mut srv = Srv {
        allowed_key,
        size: Arc::new(Mutex::new((0, 0))),
        forwarded: forwarded.clone(),
        sessions: Arc::default(),
        channels: Arc::default(),
        exec_stdin: Arc::default(),
        closed: closed.clone(),
    };
    tokio::spawn(async move {
        let _ = srv.run_on_socket(config, &listener).await;
    });
    TestServer {
        port,
        host_key: public,
        forwarded,
        closed,
    }
}

pub fn temp_dir() -> PathBuf {
    let d = std::env::temp_dir().join(format!("orbit-test-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&d).unwrap();
    d
}

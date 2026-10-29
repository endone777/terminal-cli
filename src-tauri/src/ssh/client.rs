//! Establishing an authenticated SSH connection, optionally through jump hosts.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use russh::client::{self, Handle};
use russh::keys::PublicKeyOrCertificate;
use russh::keys::{HashAlg, PublicKey};

use super::auth::{authenticate, Credentials};
use super::known_hosts::{self, Check};
use super::prompts::{PromptRequest, SharedPrompter};
use crate::error::{Error, Result};

#[derive(Debug, Clone, Default)]
pub struct Target {
    pub host: String,
    pub port: u16,
    pub user: String,
    pub creds: Credentials,
    /// Hosts to hop through, outermost first.
    pub jumps: Vec<Target>,
    /// Override for tests; defaults to ~/.ssh/known_hosts.
    pub known_hosts: Option<PathBuf>,
}

impl Target {
    pub fn label(&self) -> String {
        if self.port == 22 {
            format!("{}@{}", self.user, self.host)
        } else {
            format!("{}@{}:{}", self.user, self.host, self.port)
        }
    }
}

pub struct ClientHandler {
    host: String,
    port: u16,
    known_hosts: Option<PathBuf>,
    prompter: SharedPrompter,
    /// Set while the user looks at a host key question: that time is not
    /// the server's, so the connect timeout does not run.
    asking: Arc<AtomicBool>,
}

fn fingerprint(key: &PublicKey) -> String {
    key.fingerprint(HashAlg::Sha256).to_string()
}

impl ClientHandler {
    async fn verify(&self, key: &PublicKey) -> std::result::Result<bool, russh::Error> {
        self.asking.store(true, Ordering::Relaxed);
        let r = self.verify_inner(key).await;
        self.asking.store(false, Ordering::Relaxed);
        r
    }

    async fn verify_inner(&self, key: &PublicKey) -> std::result::Result<bool, russh::Error> {
        let Some(path) = self.known_hosts.clone().or_else(known_hosts::default_path) else {
            log::warn!("no home directory: cannot check known_hosts");
            return Ok(false);
        };
        let algorithm = key.algorithm().to_string();
        match known_hosts::check(&path, &self.host, self.port, key) {
            Ok(Check::Known) => Ok(true),
            Ok(Check::Unknown) => {
                let answer = self
                    .prompter
                    .ask(PromptRequest::HostKeyUnknown {
                        host: self.host.clone(),
                        port: self.port,
                        algorithm,
                        fingerprint: fingerprint(key),
                    })
                    .await;
                match answer.as_deref() {
                    Some("save") => {
                        if let Err(e) = known_hosts::replace(&path, &self.host, self.port, key) {
                            log::warn!("could not update known_hosts: {e}");
                        }
                        Ok(true)
                    }
                    Some("once") => Ok(true),
                    _ => Ok(false),
                }
            }
            Ok(Check::Changed { line }) => {
                let answer = self
                    .prompter
                    .ask(PromptRequest::HostKeyChanged {
                        host: self.host.clone(),
                        port: self.port,
                        algorithm,
                        fingerprint: fingerprint(key),
                        line,
                    })
                    .await;
                match answer.as_deref() {
                    // The server was reinstalled or its key rotated: record the new key.
                    Some("replace") => {
                        if let Err(e) = known_hosts::replace(&path, &self.host, self.port, key) {
                            log::warn!("could not update known_hosts: {e}");
                        }
                        Ok(true)
                    }
                    Some("once") => Ok(true),
                    _ => Ok(false),
                }
            }
            Err(e) => {
                log::warn!("known_hosts check failed: {e}");
                Ok(false)
            }
        }
    }
}

impl client::Handler for ClientHandler {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        server_public_key: &PublicKeyOrCertificate,
    ) -> std::result::Result<bool, Self::Error> {
        match server_public_key {
            PublicKeyOrCertificate::PublicKey { key, .. } => self.verify(key).await,
            PublicKeyOrCertificate::Certificate(cert) => {
                let key = PublicKey::from(cert.public_key().clone());
                self.verify(&key).await
            }
        }
    }
}

pub type SshHandle = Handle<ClientHandler>;

/// A live connection. Jump-host handles are kept alive for as long as it exists.
pub struct Connection {
    pub handle: SshHandle,
    _jumps: Vec<SshHandle>,
}

fn config() -> Arc<client::Config> {
    let s = crate::config::load().ssh;
    Arc::new(client::Config {
        keepalive_interval: Some(Duration::from_secs(s.keepalive_seconds.clamp(5, 600))),
        keepalive_max: 3,
        nodelay: true,
        ..Default::default()
    })
}

fn connect_timeout() -> Duration {
    Duration::from_secs(crate::config::load().ssh.connect_timeout.clamp(3, 300))
}

pub async fn connect(target: &Target, prompter: SharedPrompter) -> Result<Connection> {
    let mut jumps: Vec<SshHandle> = Vec::new();

    for (i, hop) in target.jumps.iter().enumerate() {
        prompter.status("connecting_jump", &hop.label());
        let mut handle = match jumps.last() {
            None => connect_tcp(hop, prompter.clone()).await?,
            Some(prev) => connect_via(prev, hop, prompter.clone()).await?,
        };
        authenticate(&mut handle, hop, prompter.clone())
            .await
            .map_err(|e| match e {
                coded @ Error::Coded { .. } => coded,
                e => Error::coded_arg(
                    "ssh.jump_failed",
                    format!("{}: {e}", hop.label()),
                    format!("jump host #{} ({}): {e}", i + 1, hop.label()),
                ),
            })?;
        jumps.push(handle);
    }

    prompter.status("connecting", &target.label());
    let mut handle = match jumps.last() {
        None => connect_tcp(target, prompter.clone()).await?,
        Some(prev) => connect_via(prev, target, prompter.clone()).await?,
    };
    authenticate(&mut handle, target, prompter.clone()).await?;
    Ok(Connection {
        handle,
        _jumps: jumps,
    })
}

fn handler_for(t: &Target, prompter: SharedPrompter, asking: Arc<AtomicBool>) -> ClientHandler {
    ClientHandler {
        host: t.host.clone(),
        port: t.port,
        known_hosts: t.known_hosts.clone(),
        prompter,
        asking,
    }
}

/// Like `tokio::time::timeout`, but the clock stops while `asking` is set.
async fn with_timeout<F, T>(t: &Target, asking: &AtomicBool, fut: F) -> Result<T>
where
    F: std::future::Future<Output = std::result::Result<T, russh::Error>>,
{
    const TICK: Duration = Duration::from_millis(200);
    let limit = connect_timeout();
    let mut waited = Duration::ZERO;
    tokio::pin!(fut);
    loop {
        tokio::select! {
            r = &mut fut => return r.map_err(|e| connect_error(t, e)),
            _ = tokio::time::sleep(TICK) => {
                if !asking.load(Ordering::Relaxed) {
                    waited += TICK;
                    if waited >= limit {
                        return Err(timed_out(t));
                    }
                }
            }
        }
    }
}

async fn connect_tcp(t: &Target, prompter: SharedPrompter) -> Result<SshHandle> {
    let asking = Arc::new(AtomicBool::new(false));
    let fut = client::connect(
        config(),
        (t.host.as_str(), t.port),
        handler_for(t, prompter, asking.clone()),
    );
    with_timeout(t, &asking, fut).await
}

fn timed_out(t: &Target) -> Error {
    Error::coded_arg(
        "ssh.timeout",
        t.label(),
        format!("connection to {} timed out", t.label()),
    )
}

async fn connect_via(jump: &SshHandle, t: &Target, prompter: SharedPrompter) -> Result<SshHandle> {
    let channel = jump
        .channel_open_direct_tcpip(t.host.clone(), t.port as u32, "127.0.0.1", 0)
        .await
        .map_err(|e| {
            Error::coded_arg(
                "ssh.jump_unreachable",
                format!("{}: {e}", t.label()),
                format!("jump host could not reach {}: {e}", t.label()),
            )
        })?;
    let asking = Arc::new(AtomicBool::new(false));
    let fut = client::connect_stream(
        config(),
        channel.into_stream(),
        handler_for(t, prompter, asking.clone()),
    );
    with_timeout(t, &asking, fut).await
}

fn connect_error(t: &Target, e: russh::Error) -> Error {
    match e {
        russh::Error::UnknownKey => Error::coded_arg(
            "ssh.hostkey_rejected",
            t.host.clone(),
            format!("host key for {} was rejected", t.host),
        ),
        e => {
            let detail = format!("{}: {e}", t.label());
            Error::coded_arg("ssh.connect_failed", detail.clone(), detail)
        }
    }
}

/// A session channel that is closed on the server when dropped, also when
/// the future holding it is cancelled (a timeout, an aborted task). russh
/// does not do that by itself, and every channel left open keeps its remote
/// command running and counts against the server's MaxSessions (10 by default).
pub struct ClosingChannel(Option<russh::Channel<client::Msg>>);

impl ClosingChannel {
    pub async fn open(conn: &Connection) -> Result<Self> {
        let ch = conn
            .handle
            .channel_open_session()
            .await
            .map_err(other_err)?;
        Ok(Self(Some(ch)))
    }
}

impl std::ops::Deref for ClosingChannel {
    type Target = russh::Channel<client::Msg>;
    fn deref(&self) -> &Self::Target {
        self.0.as_ref().expect("channel present until drop")
    }
}

impl std::ops::DerefMut for ClosingChannel {
    fn deref_mut(&mut self) -> &mut Self::Target {
        self.0.as_mut().expect("channel present until drop")
    }
}

impl Drop for ClosingChannel {
    fn drop(&mut self) {
        let Some(ch) = self.0.take() else {
            return;
        };
        // Sending needs the runtime; a channel the server already closed
        // ignores these.
        if let Ok(rt) = tokio::runtime::Handle::try_current() {
            rt.spawn(async move {
                // TERM stops a command between its writes at once (OpenSSH
                // 7.9+); the close covers older servers.
                let _ = ch.signal(russh::Sig::TERM).await;
                let _ = ch.eof().await;
                let _ = ch.close().await;
            });
        }
    }
}

/// Runs a non-interactive command on the server and returns its stdout
/// (truncated to `max_bytes`). Used for path completion and history import.
pub async fn exec(
    conn: &Connection,
    command: &str,
    timeout: Duration,
    max_bytes: usize,
) -> Result<String> {
    use russh::ChannelMsg;
    let run = async {
        // Closed when dropped, also when the timeout below cancels this.
        let mut ch = ClosingChannel::open(conn).await?;
        ch.exec(true, command).await.map_err(other_err)?;
        let mut out: Vec<u8> = Vec::new();
        while let Some(msg) = ch.wait().await {
            match msg {
                ChannelMsg::Data { data } => {
                    out.extend_from_slice(&data);
                    if out.len() >= max_bytes {
                        out.truncate(max_bytes);
                        let _ = ch.close().await;
                        break;
                    }
                }
                ChannelMsg::Eof | ChannelMsg::Close => break,
                _ => {}
            }
        }
        Ok::<_, Error>(String::from_utf8_lossy(&out).into_owned())
    };
    tokio::time::timeout(timeout, run)
        .await
        .map_err(|_| Error::Other("remote command timed out".into()))?
}

fn other_err(e: russh::Error) -> Error {
    Error::Other(e.to_string())
}

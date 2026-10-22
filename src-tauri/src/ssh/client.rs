//! Establishing an authenticated SSH connection, optionally through jump hosts.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use russh::client::{self, Handle};
use russh::keys::PublicKeyOrCertificate;
use russh::keys::{self, HashAlg, PublicKey};

use super::auth::{authenticate, Credentials};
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
}

fn fingerprint(key: &PublicKey) -> String {
    key.fingerprint(HashAlg::Sha256).to_string()
}

impl ClientHandler {
    async fn verify(&self, key: &PublicKey) -> std::result::Result<bool, russh::Error> {
        let known = match &self.known_hosts {
            Some(p) => keys::check_known_hosts_path(&self.host, self.port, key, p),
            None => keys::check_known_hosts(&self.host, self.port, key),
        };
        let algorithm = key.algorithm().to_string();
        match known {
            Ok(true) => Ok(true),
            Ok(false) => {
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
                        let learned = match &self.known_hosts {
                            Some(p) => keys::known_hosts::learn_known_hosts_path(
                                &self.host, self.port, key, p,
                            ),
                            None => {
                                keys::known_hosts::learn_known_hosts(&self.host, self.port, key)
                            }
                        };
                        if let Err(e) = learned {
                            log::warn!("could not update known_hosts: {e}");
                        }
                        Ok(true)
                    }
                    Some("once") => Ok(true),
                    _ => Ok(false),
                }
            }
            Err(keys::Error::KeyChanged { line }) => {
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
                Ok(answer.as_deref() == Some("once"))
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

fn handler_for(t: &Target, prompter: SharedPrompter) -> ClientHandler {
    ClientHandler {
        host: t.host.clone(),
        port: t.port,
        known_hosts: t.known_hosts.clone(),
        prompter,
    }
}

async fn connect_tcp(t: &Target, prompter: SharedPrompter) -> Result<SshHandle> {
    let fut = client::connect(
        config(),
        (t.host.as_str(), t.port),
        handler_for(t, prompter),
    );
    tokio::time::timeout(connect_timeout(), fut)
        .await
        .map_err(|_| timed_out(t))?
        .map_err(|e| connect_error(t, e))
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
    let fut = client::connect_stream(config(), channel.into_stream(), handler_for(t, prompter));
    tokio::time::timeout(connect_timeout(), fut)
        .await
        .map_err(|_| timed_out(t))?
        .map_err(|e| connect_error(t, e))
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
        let mut ch = conn
            .handle
            .channel_open_session()
            .await
            .map_err(other_err)?;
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

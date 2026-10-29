//! Authentication: explicit key, default keys, ssh-agent, password, keyboard-interactive.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use russh::client::{AuthResult, KeyboardInteractiveAuthResponse};
use russh::keys::{self, PrivateKey, PrivateKeyWithHashAlg};
use russh::MethodKind;
use serde::{Deserialize, Serialize};

use super::client::{SshHandle, Target};
use super::prompts::{KbdPrompt, PromptRequest, SharedPrompter};
use crate::error::{other, Error, Result};

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AuthMethod {
    /// Like OpenSSH: keys, then agent, then password / keyboard-interactive.
    #[default]
    Auto,
    Password,
    Key,
    Agent,
}

#[derive(Debug, Clone, Default)]
pub struct Credentials {
    pub method: AuthMethod,
    pub password: Option<String>,
    pub key_path: Option<PathBuf>,
    pub passphrase: Option<String>,
}

fn cancelled() -> Error {
    Error::coded("ssh.cancelled", "authentication cancelled")
}

pub async fn authenticate(
    handle: &mut SshHandle,
    t: &Target,
    prompter: SharedPrompter,
) -> Result<()> {
    let c = &t.creds;
    let user = t.user.as_str();
    let use_keys = matches!(c.method, AuthMethod::Auto | AuthMethod::Key);
    let use_agent = matches!(c.method, AuthMethod::Auto | AuthMethod::Agent);
    let use_password = matches!(c.method, AuthMethod::Auto | AuthMethod::Password);

    if use_keys {
        let paths = match &c.key_path {
            Some(p) => vec![p.clone()],
            None if c.method == AuthMethod::Auto => default_keys(),
            None => return Err(Error::coded("ssh.no_key", "no key file configured")),
        };
        // Only the "key" method insists on its key. In Auto a configured key that
        // cannot be read (a .pub for an agent, a file from another machine) is
        // skipped like OpenSSH does, and the agent or password still get a go.
        let explicit = c.method == AuthMethod::Key;
        for path in paths {
            let Some(key) = load_key(&path, c.passphrase.as_deref(), &prompter, explicit).await?
            else {
                continue;
            };
            prompter.status("trying_key", &path.display().to_string());
            if auth_with_key(handle, user, key).await? {
                return Ok(());
            }
        }
    }

    if use_agent && auth_with_agent(handle, user, &prompter).await? {
        return Ok(());
    }

    if use_password {
        let mut stored_failed = false;
        if let Some(pw) = &c.password {
            match handle
                .authenticate_password(user, pw)
                .await
                .map_err(other)?
            {
                AuthResult::Success => return Ok(()),
                // Wrong only if the server takes passwords at all; a PAM-only
                // server ("password" off) still gets it at its "Password:" prompt.
                AuthResult::Failure {
                    remaining_methods, ..
                } => stored_failed = remaining_methods.contains(&MethodKind::Password),
            }
        }
        let mut stored = if stored_failed {
            None
        } else {
            c.password.as_deref()
        };
        // A typo at the prompt gets another try, as in OpenSSH.
        let mut outcome = KbdOutcome::Failed;
        for _ in 0..3 {
            outcome = keyboard_interactive(handle, t, stored.take(), &prompter).await?;
            if !matches!(outcome, KbdOutcome::Failed) {
                break;
            }
        }
        match outcome {
            KbdOutcome::Success => return Ok(()),
            KbdOutcome::Failed => {}
            KbdOutcome::Unsupported => {
                for _ in 0..3 {
                    let pw = prompter
                        .ask(PromptRequest::Password {
                            user: user.to_string(),
                            host: t.host.clone(),
                        })
                        .await
                        .ok_or_else(cancelled)?;
                    if handle
                        .authenticate_password(user, pw)
                        .await
                        .map_err(other)?
                        .success()
                    {
                        return Ok(());
                    }
                }
            }
        }
    }

    Err(Error::coded_arg(
        "ssh.auth_failed",
        t.label(),
        format!("authentication failed for {}", t.label()),
    ))
}

fn default_keys() -> Vec<PathBuf> {
    let Some(home) = dirs::home_dir() else {
        return Vec::new();
    };
    ["id_ed25519", "id_ecdsa", "id_rsa"]
        .iter()
        .map(|n| home.join(".ssh").join(n))
        .filter(|p| p.exists())
        .collect()
}

/// Loads a private key, asking for the passphrase if it is encrypted.
/// Returns `None` for unusable default keys (an explicit key turns that into an error).
async fn load_key(
    path: &Path,
    passphrase: Option<&str>,
    prompter: &SharedPrompter,
    explicit: bool,
) -> Result<Option<PrivateKey>> {
    let path = expand_tilde(path);
    match keys::load_secret_key(&path, None) {
        Ok(k) => return Ok(Some(k)),
        Err(keys::Error::KeyIsEncrypted) => {}
        Err(e) if explicit => {
            let detail = format!("{}: {e}", path.display());
            return Err(Error::coded_arg(
                "ssh.key_unreadable",
                detail.clone(),
                format!("cannot read key {detail}"),
            ));
        }
        Err(e) => {
            log::info!("skipping key {}: {e}", path.display());
            return Ok(None);
        }
    }
    if let Some(pp) = passphrase {
        if let Ok(k) = keys::load_secret_key(&path, Some(pp)) {
            return Ok(Some(k));
        }
    }
    for _ in 0..3 {
        let Some(pp) = prompter
            .ask(PromptRequest::Passphrase {
                key_path: path.display().to_string(),
            })
            .await
        else {
            // Skipping an optional default key is fine; an explicit one is required.
            return if explicit { Err(cancelled()) } else { Ok(None) };
        };
        if let Ok(k) = keys::load_secret_key(&path, Some(&pp)) {
            return Ok(Some(k));
        }
    }
    // In Auto another key, the agent or a password may still work.
    if !explicit {
        log::info!("giving up on key {}: wrong passphrase", path.display());
        return Ok(None);
    }
    Err(Error::coded_arg(
        "ssh.wrong_passphrase",
        path.display().to_string(),
        format!("wrong passphrase for {}", path.display()),
    ))
}

pub fn expand_tilde(p: &Path) -> PathBuf {
    match (p.strip_prefix("~"), dirs::home_dir()) {
        (Ok(rest), Some(home)) => home.join(rest),
        _ => p.to_path_buf(),
    }
}

async fn auth_with_key(handle: &mut SshHandle, user: &str, key: PrivateKey) -> Result<bool> {
    let hash = handle
        .best_supported_rsa_hash()
        .await
        .map_err(other)?
        .flatten();
    let res = handle
        .authenticate_publickey(user, PrivateKeyWithHashAlg::new(Arc::new(key), hash))
        .await
        .map_err(other)?;
    Ok(res.success())
}

async fn auth_with_agent(
    handle: &mut SshHandle,
    user: &str,
    prompter: &SharedPrompter,
) -> Result<bool> {
    #[cfg(unix)]
    let agent = keys::agent::client::AgentClient::connect_env()
        .await
        .map(|a| a.dynamic());
    #[cfg(windows)]
    let agent =
        match keys::agent::client::AgentClient::connect_named_pipe(r"\\.\pipe\openssh-ssh-agent")
            .await
        {
            Ok(a) => Ok(a.dynamic()),
            Err(_) => keys::agent::client::AgentClient::connect_pageant()
                .await
                .map(|a| a.dynamic()),
        };
    let Ok(mut agent) = agent else {
        return Ok(false);
    };
    let identities = match agent.request_identities().await {
        Ok(ids) => ids,
        Err(e) => {
            log::info!("ssh-agent: {e}");
            return Ok(false);
        }
    };
    let hash = handle
        .best_supported_rsa_hash()
        .await
        .map_err(other)?
        .flatten();
    for id in identities {
        let keys::agent::AgentIdentity::PublicKey { key, comment } = id else {
            continue;
        };
        prompter.status("trying_agent_key", &comment);
        match handle
            .authenticate_publickey_with(user, key, hash, &mut agent)
            .await
        {
            Ok(r) if r.success() => return Ok(true),
            Ok(_) => {}
            Err(e) => log::info!("agent signing failed: {e}"),
        }
    }
    Ok(false)
}

enum KbdOutcome {
    Success,
    Failed,
    Unsupported,
}

async fn keyboard_interactive(
    handle: &mut SshHandle,
    t: &Target,
    stored_password: Option<&str>,
    prompter: &SharedPrompter,
) -> Result<KbdOutcome> {
    let mut resp = handle
        .authenticate_keyboard_interactive_start(t.user.as_str(), None)
        .await
        .map_err(other)?;
    let mut stored = stored_password;
    let mut answered_any = false;
    loop {
        match resp {
            KeyboardInteractiveAuthResponse::Success => return Ok(KbdOutcome::Success),
            KeyboardInteractiveAuthResponse::Failure { .. } => {
                // A server that rejects immediately does not support this method.
                return Ok(if answered_any {
                    KbdOutcome::Failed
                } else {
                    KbdOutcome::Unsupported
                });
            }
            KeyboardInteractiveAuthResponse::InfoRequest {
                name,
                instructions,
                prompts,
            } => {
                let answers = if prompts.is_empty() {
                    Vec::new()
                } else if let (Some(pw), [p]) = (stored, prompts.as_slice()) {
                    // A single hidden "Password:" prompt can use the saved password once.
                    if !p.echo && p.prompt.to_lowercase().contains("password") {
                        stored = None;
                        vec![pw.to_string()]
                    } else {
                        ask_kbd(t, name, instructions, &prompts, prompter).await?
                    }
                } else {
                    ask_kbd(t, name, instructions, &prompts, prompter).await?
                };
                answered_any = true;
                resp = handle
                    .authenticate_keyboard_interactive_respond(answers)
                    .await
                    .map_err(other)?;
            }
        }
    }
}

async fn ask_kbd(
    t: &Target,
    name: String,
    instructions: String,
    prompts: &[russh::client::Prompt],
    prompter: &SharedPrompter,
) -> Result<Vec<String>> {
    let reply = prompter
        .ask(PromptRequest::KeyboardInteractive {
            host: t.host.clone(),
            name,
            instructions,
            prompts: prompts
                .iter()
                .map(|p| KbdPrompt {
                    prompt: p.prompt.clone(),
                    echo: p.echo,
                })
                .collect(),
        })
        .await
        .ok_or_else(cancelled)?;
    let answers: Vec<String> = serde_json::from_str(&reply).map_err(other)?;
    if answers.len() != prompts.len() {
        return Err(Error::Other("wrong number of answers".into()));
    }
    Ok(answers)
}

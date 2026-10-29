//! Commands for database tabs (PostgreSQL): connect, run, cancel, schema, close.

use std::sync::Arc;

use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tauri::State;

use super::ssh::{resolve_target, unlock_vault, ChannelPrompter, SshSpawnTarget};
use crate::db::schema::{self, Schema};
use crate::db::{ConnectOptions, DbHub, DbInfo, DbSession, QueryOutput, Route, SslMode};
use crate::error::{Error, Result};
use crate::hosts::secrets::{self, SecretKind};
use crate::hosts::store::HostStore;
use crate::session::SessionEvent;
use crate::ssh::client;
use crate::ssh::prompts::{PromptBroker, PromptRequest};
use crate::vault::Vault;

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum DbTarget {
    /// A saved PostgreSQL host; its jump host field is the SSH host to tunnel through.
    /// `database` overrides the host's own (switching databases in the tab).
    #[serde(rename_all = "camelCase")]
    Host {
        host_id: String,
        #[serde(default)]
        database: Option<String>,
    },
    /// Settings as typed (the host editor's "Test connection" checks the form, not
    /// what is stored). With no password given, `saved_password_of` names the saved
    /// host whose stored password to use.
    #[serde(rename_all = "camelCase")]
    Direct {
        #[serde(flatten)]
        options: ConnectOptions,
        ssh_host_id: Option<String>,
        #[serde(default)]
        saved_password_of: Option<String>,
    },
}

/// SSH questions while opening a tunnel (same shape as the terminal's).
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum DbEvent {
    Status { code: String, arg: String },
    Prompt { id: String, request: PromptRequest },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DbOpened {
    pub id: String,
    #[serde(flatten)]
    pub info: DbInfo,
}

/// The connection settings of a saved host (`options` holds database, sslMode, readOnly).
pub(crate) fn host_options(h: &crate::hosts::store::Host) -> ConnectOptions {
    let o = &h.options;
    ConnectOptions {
        host: h.host.clone(),
        port: h.port,
        user: if h.user.is_empty() {
            "postgres".into()
        } else {
            h.user.clone()
        },
        database: o["database"].as_str().unwrap_or("").to_string(),
        ssl_mode: serde_json::from_value(o["sslMode"].clone()).unwrap_or_default(),
        read_only: o["readOnly"].as_bool().unwrap_or(false),
    }
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn db_connect(
    hub: State<'_, Arc<DbHub>>,
    hosts: State<'_, Arc<HostStore>>,
    vault: State<'_, Arc<Vault>>,
    broker: State<'_, Arc<PromptBroker>>,
    target: DbTarget,
    password: Option<String>,
    remember: Option<bool>,
    on_event: Channel<DbEvent>,
) -> Result<DbOpened> {
    let ev = on_event.clone();
    let prompter = Arc::new(ChannelPrompter {
        send: Box::new(move |e| {
            let mapped = match e {
                SessionEvent::Prompt { id, request } => DbEvent::Prompt { id, request },
                SessionEvent::Status { code, arg } => DbEvent::Status { code, arg },
                _ => return true,
            };
            ev.send(mapped).is_ok()
        }),
        broker: broker.inner().clone(),
    });

    let mut password = password.filter(|p| !p.is_empty());
    let typed = password.is_some();
    let (options, ssh_host, host_id) = match target {
        DbTarget::Host { host_id, database } => {
            let h = hosts.effective(hosts.get(&host_id)?)?;
            hosts.touch(&host_id);
            if password.is_none() && h.password_saved {
                unlock_vault(vault.inner().clone(), prompter.as_ref()).await?;
                password = secrets::get(&vault, &host_id, SecretKind::Password);
            }
            let mut options = host_options(&h);
            if let Some(db) = database.filter(|d| !d.is_empty()) {
                options.database = db;
            }
            (options, h.jump_host_id.clone(), Some(host_id))
        }
        DbTarget::Direct {
            options,
            ssh_host_id,
            saved_password_of,
        } => {
            if let Some(saved) = saved_password_of.filter(|_| password.is_none()) {
                if hosts.get(&saved)?.password_saved {
                    unlock_vault(vault.inner().clone(), prompter.as_ref()).await?;
                    password = secrets::get(&vault, &saved, SecretKind::Password);
                }
            }
            (options, ssh_host_id, None)
        }
    };

    let route = match ssh_host {
        Some(via) => {
            let (target, used) = resolve_target(
                SshSpawnTarget::Host { host_id: via },
                &hosts,
                vault.inner(),
                prompter.as_ref(),
            )
            .await?;
            let conn = client::connect(&target, prompter.clone()).await?;
            if let Some(h) = &used {
                hosts.touch(h);
            }
            Route::Tunnel(Arc::new(conn))
        }
        None => Route::Direct,
    };
    let session = DbSession::connect(route, options, password.as_deref()).await?;

    // A password typed in the form is saved when asked, once it worked.
    if let (Some(id), Some(pw), true, Some(true)) = (&host_id, &password, typed, remember) {
        unlock_vault(vault.inner().clone(), prompter.as_ref())
            .await
            .ok();
        if vault.status().unlocked {
            secrets::set(&vault, id, SecretKind::Password, pw)?;
            hosts.set_secret_flag(id, SecretKind::Password, true)?;
        }
    }

    let id = uuid::Uuid::new_v4().to_string();
    let info = session.info.clone();
    hub.insert(id.clone(), session);
    Ok(DbOpened { id, info })
}

#[tauri::command]
pub async fn db_query(
    hub: State<'_, Arc<DbHub>>,
    id: String,
    sql: String,
    max_rows: Option<usize>,
) -> Result<QueryOutput> {
    let session = hub.get(&id)?;
    Ok(session
        .run(&sql, max_rows.unwrap_or(5000).clamp(1, 200_000))
        .await)
}

#[tauri::command]
pub async fn db_cancel(hub: State<'_, Arc<DbHub>>, id: String) -> Result<()> {
    hub.get(&id)?.cancel().await
}

#[tauri::command]
pub async fn db_schema(hub: State<'_, Arc<DbHub>>, id: String) -> Result<Schema> {
    let session = hub.get(&id)?;
    schema::load(&session).await
}

#[tauri::command]
pub fn db_close(hub: State<'_, Arc<DbHub>>, id: String) {
    hub.remove(&id);
}

/// Parses `postgres://user:pass@host:port/db?sslmode=…` for the host editor.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ParsedUrl {
    pub host: String,
    pub port: u16,
    pub user: String,
    pub password: Option<String>,
    pub database: String,
    pub ssl_mode: SslMode,
}

#[tauri::command]
pub fn db_parse_url(url: String) -> Result<ParsedUrl> {
    parse_url(&url).ok_or_else(|| Error::coded("db.bad_url", "not a postgres:// URL"))
}

fn unescape(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(b) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(b);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

pub(crate) fn parse_url(url: &str) -> Option<ParsedUrl> {
    let rest = url
        .trim()
        .strip_prefix("postgresql://")
        .or_else(|| url.trim().strip_prefix("postgres://"))?;
    let (main, query) = rest.split_once('?').unwrap_or((rest, ""));
    let (auth_host, db) = main.split_once('/').unwrap_or((main, ""));
    let (auth, hostport) = match auth_host.rsplit_once('@') {
        Some((a, h)) => (Some(a), h),
        None => (None, auth_host),
    };
    let (user, password) = match auth {
        Some(a) => match a.split_once(':') {
            Some((u, p)) => (unescape(u), Some(unescape(p))),
            None => (unescape(a), None),
        },
        None => (String::new(), None),
    };
    let (host, port) = if let Some(h) = hostport.strip_prefix('[') {
        // [::1]:5432
        let (h, p) = h.split_once(']')?;
        (
            h.to_string(),
            p.strip_prefix(':')
                .and_then(|p| p.parse().ok())
                .unwrap_or(5432),
        )
    } else {
        match hostport.rsplit_once(':') {
            Some((h, p)) => (h.to_string(), p.parse().ok()?),
            None => (hostport.to_string(), 5432),
        }
    };
    let mut ssl_mode = SslMode::Prefer;
    for kv in query.split('&') {
        if let Some(v) = kv.strip_prefix("sslmode=") {
            ssl_mode = match v {
                "disable" | "allow" => SslMode::Disable,
                "require" | "verify-ca" => SslMode::Require,
                "verify-full" => SslMode::VerifyFull,
                _ => SslMode::Prefer,
            };
        }
    }
    Some(ParsedUrl {
        host: if host.is_empty() {
            "localhost".into()
        } else {
            unescape(&host)
        },
        port,
        user,
        password,
        database: unescape(db),
        ssl_mode,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_connection_urls() {
        let u =
            parse_url("postgres://app:p%40ss@db.example.com:6543/shop?sslmode=require").unwrap();
        assert_eq!(
            (
                u.host.as_str(),
                u.port,
                u.user.as_str(),
                u.password.as_deref(),
                u.database.as_str()
            ),
            ("db.example.com", 6543, "app", Some("p@ss"), "shop")
        );
        assert_eq!(u.ssl_mode, SslMode::Require);
        let u = parse_url("postgresql://localhost/test").unwrap();
        assert_eq!((u.port, u.user.as_str(), u.password), (5432, "", None));
        let u = parse_url("postgres://u@[::1]:5433/x").unwrap();
        assert_eq!((u.host.as_str(), u.port), ("::1", 5433));
        assert!(parse_url("mysql://x").is_none());
    }

    #[test]
    fn direct_target_reads_form_fields_and_saved_password_host() {
        let t: DbTarget = serde_json::from_value(serde_json::json!({
            "type": "direct",
            "host": "db.local",
            "port": 6543,
            "user": "app",
            "database": "shop",
            "sslMode": "require",
            "readOnly": true,
            "sshHostId": null,
            "savedPasswordOf": "h1",
        }))
        .unwrap();
        match t {
            DbTarget::Direct {
                options,
                ssh_host_id,
                saved_password_of,
            } => {
                assert_eq!((options.host.as_str(), options.port), ("db.local", 6543));
                assert_eq!(
                    (options.user.as_str(), options.database.as_str()),
                    ("app", "shop")
                );
                assert_eq!(options.ssl_mode, SslMode::Require);
                assert!(options.read_only);
                assert_eq!(
                    (ssh_host_id, saved_password_of.as_deref()),
                    (None, Some("h1"))
                );
            }
            DbTarget::Host { .. } => panic!("expected a direct target"),
        }
        // Older callers omit the field.
        let t: DbTarget = serde_json::from_value(serde_json::json!({
            "type": "direct", "host": "x", "port": 5432, "user": "u", "database": "",
            "sslMode": "prefer", "readOnly": false, "sshHostId": null,
        }))
        .unwrap();
        assert!(matches!(
            t,
            DbTarget::Direct {
                saved_password_of: None,
                ..
            }
        ));
    }
}

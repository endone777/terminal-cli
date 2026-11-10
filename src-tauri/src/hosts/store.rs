use std::path::Path;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};

use super::secrets::{self, SecretKind};
use crate::error::{other, Error, Result};
use crate::ssh::auth::{AuthMethod, Credentials};
use crate::ssh::client::Target;
use crate::vault::Vault;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Host {
    /// Empty when creating a new host.
    #[serde(default)]
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub group: String,
    pub host: String,
    #[serde(default = "default_port")]
    pub port: u16,
    #[serde(default)]
    pub user: String,
    #[serde(default)]
    pub auth: AuthMethod,
    #[serde(default)]
    pub key_path: Option<String>,
    #[serde(default)]
    pub jump_host_id: Option<String>,
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub notes: String,
    /// Read-only flags maintained by the backend.
    #[serde(default)]
    pub password_saved: bool,
    #[serde(default)]
    pub passphrase_saved: bool,
    #[serde(default)]
    pub last_used: Option<i64>,
    /// Order inside its folder (drag and drop).
    #[serde(default)]
    pub position: i64,
    /// "ssh" (terminal), "sftp" (files first) or "vnc" (remote desktop;
    /// `jump_host_id` is then the SSH host the VNC connection tunnels through).
    #[serde(default = "default_kind")]
    pub kind: String,
    /// Settings of the kind, e.g. for "postgres": database, sslMode, readOnly.
    #[serde(default = "empty_options")]
    pub options: serde_json::Value,
    /// Pinned to the top of the sidebar (set with `set_favorite`, not by `save`).
    #[serde(default)]
    pub favorite: bool,
}

fn empty_options() -> serde_json::Value {
    serde_json::json!({})
}

fn default_kind() -> String {
    "ssh".into()
}

fn default_port() -> u16 {
    22
}

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS hosts (
    id               TEXT PRIMARY KEY,
    name             TEXT NOT NULL,
    grp              TEXT NOT NULL DEFAULT '',
    host             TEXT NOT NULL,
    port             INTEGER NOT NULL DEFAULT 22,
    user             TEXT NOT NULL DEFAULT '',
    auth             TEXT NOT NULL DEFAULT 'auto',
    key_path         TEXT,
    jump_host_id     TEXT,
    color            TEXT,
    notes            TEXT NOT NULL DEFAULT '',
    password_saved   INTEGER NOT NULL DEFAULT 0,
    passphrase_saved INTEGER NOT NULL DEFAULT 0,
    last_used        INTEGER,
    created_at       INTEGER NOT NULL
);
";

const COLUMNS: &str =
    "id, name, grp, host, port, user, auth, key_path, jump_host_id, color, notes, \
                       password_saved, passphrase_saved, last_used, position, kind, options, favorite";

fn from_row(r: &Row) -> rusqlite::Result<Host> {
    let auth: String = r.get(6)?;
    Ok(Host {
        id: r.get(0)?,
        name: r.get(1)?,
        group: r.get(2)?,
        host: r.get(3)?,
        port: r.get(4)?,
        user: r.get(5)?,
        auth: serde_json::from_value(serde_json::Value::String(auth)).unwrap_or_default(),
        key_path: r.get(7)?,
        jump_host_id: r.get(8)?,
        color: r.get(9)?,
        notes: r.get(10)?,
        password_saved: r.get(11)?,
        passphrase_saved: r.get(12)?,
        last_used: r.get(13)?,
        position: r.get(14)?,
        kind: r.get(15)?,
        options: serde_json::from_str(&r.get::<_, String>(16)?).unwrap_or_else(|_| empty_options()),
        favorite: r.get(17)?,
    })
}

fn auth_str(a: AuthMethod) -> String {
    serde_json::to_value(a)
        .ok()
        .and_then(|v| v.as_str().map(String::from))
        .unwrap_or_else(|| "auto".into())
}

pub struct HostStore {
    pub(super) db: Mutex<Connection>,
}

impl HostStore {
    pub fn open(path: &Path) -> Result<Self> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        Self::with_connection(Connection::open(path).map_err(other)?)
    }

    pub fn in_memory() -> Result<Self> {
        Self::with_connection(Connection::open_in_memory().map_err(other)?)
    }

    fn with_connection(db: Connection) -> Result<Self> {
        db.execute_batch(SCHEMA).map_err(other)?;
        db.execute_batch(super::folders::SCHEMA).map_err(other)?;
        super::folders::migrate(&db)?;
        // Added with folders: manual order inside a folder.
        let has_position = db
            .prepare("SELECT 1 FROM pragma_table_info('hosts') WHERE name = 'position'")
            .and_then(|mut st| st.exists([]))
            .map_err(other)?;
        if !has_position {
            db.execute_batch("ALTER TABLE hosts ADD COLUMN position INTEGER NOT NULL DEFAULT 0")
                .map_err(other)?;
        }
        let has_kind = db
            .prepare("SELECT 1 FROM pragma_table_info('hosts') WHERE name = 'kind'")
            .and_then(|mut st| st.exists([]))
            .map_err(other)?;
        if !has_kind {
            db.execute_batch("ALTER TABLE hosts ADD COLUMN kind TEXT NOT NULL DEFAULT 'ssh'")
                .map_err(other)?;
        }
        let has_options = db
            .prepare("SELECT 1 FROM pragma_table_info('hosts') WHERE name = 'options'")
            .and_then(|mut st| st.exists([]))
            .map_err(other)?;
        if !has_options {
            db.execute_batch("ALTER TABLE hosts ADD COLUMN options TEXT NOT NULL DEFAULT '{}'")
                .map_err(other)?;
        }
        let has_favorite = db
            .prepare("SELECT 1 FROM pragma_table_info('hosts') WHERE name = 'favorite'")
            .and_then(|mut st| st.exists([]))
            .map_err(other)?;
        if !has_favorite {
            db.execute_batch("ALTER TABLE hosts ADD COLUMN favorite INTEGER NOT NULL DEFAULT 0")
                .map_err(other)?;
        }
        Ok(Self { db: Mutex::new(db) })
    }

    pub fn list(&self) -> Result<Vec<Host>> {
        let db = self.db.lock().unwrap();
        let mut stmt = db
            .prepare(&format!(
                "SELECT {COLUMNS} FROM hosts ORDER BY grp COLLATE NOCASE, position, name COLLATE NOCASE"
            ))
            .map_err(other)?;
        let rows = stmt.query_map([], from_row).map_err(other)?;
        rows.collect::<rusqlite::Result<_>>().map_err(other)
    }

    pub fn get(&self, id: &str) -> Result<Host> {
        let db = self.db.lock().unwrap();
        db.query_row(
            &format!("SELECT {COLUMNS} FROM hosts WHERE id = ?1"),
            [id],
            from_row,
        )
        .optional()
        .map_err(other)?
        .ok_or_else(|| Error::Other(format!("host not found: {id}")))
    }

    /// Inserts or updates a host and returns it with its id.
    pub fn save(&self, mut h: Host) -> Result<Host> {
        if h.name.trim().is_empty() || h.host.trim().is_empty() {
            return Err(Error::coded("hosts.required", "name and host are required"));
        }
        if h.id.is_empty() {
            h.id = uuid::Uuid::new_v4().to_string();
        }
        if let Some(jump) = h.jump_host_id.as_deref().filter(|s| !s.is_empty()) {
            self.check_no_loop(&h.id, jump)?;
        }
        {
            let db = self.db.lock().unwrap();
            db.execute(
                "INSERT INTO hosts (id, name, grp, host, port, user, auth, key_path, jump_host_id, color, notes, created_at, kind, options)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
                 ON CONFLICT(id) DO UPDATE SET
                   name = excluded.name, grp = excluded.grp, host = excluded.host, port = excluded.port,
                   user = excluded.user, auth = excluded.auth, key_path = excluded.key_path,
                   jump_host_id = excluded.jump_host_id, color = excluded.color, notes = excluded.notes,
                   kind = excluded.kind, options = excluded.options",
                params![
                    h.id,
                    h.name.trim(),
                    super::folders::normalize(&h.group),
                    h.host.trim(),
                    h.port,
                    h.user.trim(),
                    auth_str(h.auth),
                    h.key_path.as_deref().filter(|s| !s.is_empty()),
                    h.jump_host_id.as_deref().filter(|s| !s.is_empty()),
                    h.color,
                    h.notes,
                    now(),
                    match h.kind.as_str() {
                        "vnc" | "sftp" | "postgres" => h.kind.as_str(),
                        _ => "ssh",
                    },
                    if h.options.is_object() { h.options.to_string() } else { "{}".into() }
                ],
            )
            .map_err(other)?;
        }
        self.get(&h.id)
    }

    /// Fails if making `jump` the jump host of `id` would create a loop.
    fn check_no_loop(&self, id: &str, jump: &str) -> Result<()> {
        let mut cur = Some(jump.to_string());
        for _ in 0..16 {
            let Some(j) = cur else { return Ok(()) };
            if j == id {
                return Err(Error::coded(
                    "hosts.jump_loop",
                    "jump hosts would form a loop",
                ));
            }
            cur = self.get(&j)?.jump_host_id;
        }
        Err(Error::coded("hosts.jump_too_many", "too many jump hosts"))
    }

    pub fn delete(&self, id: &str) -> Result<()> {
        {
            let db = self.db.lock().unwrap();
            db.execute("DELETE FROM hosts WHERE id = ?1", [id])
                .map_err(other)?;
            db.execute(
                "UPDATE hosts SET jump_host_id = NULL WHERE jump_host_id = ?1",
                [id],
            )
            .map_err(other)?;
        }
        Ok(())
    }

    pub fn touch(&self, id: &str) {
        let db = self.db.lock().unwrap();
        let _ = db.execute(
            "UPDATE hosts SET last_used = ?2 WHERE id = ?1",
            params![id, now()],
        );
    }

    pub fn set_favorite(&self, id: &str, favorite: bool) -> Result<()> {
        let db = self.db.lock().unwrap();
        db.execute(
            "UPDATE hosts SET favorite = ?2 WHERE id = ?1",
            params![id, favorite],
        )
        .map_err(other)?;
        Ok(())
    }

    pub fn set_secret_flag(&self, id: &str, kind: SecretKind, saved: bool) -> Result<()> {
        let col = match kind {
            SecretKind::Password => "password_saved",
            SecretKind::Passphrase => "passphrase_saved",
        };
        let db = self.db.lock().unwrap();
        db.execute(
            &format!("UPDATE hosts SET {col} = ?2 WHERE id = ?1"),
            params![id, saved],
        )
        .map_err(other)?;
        Ok(())
    }

    /// Jump hosts of `id`, outermost first.
    pub fn jump_chain(&self, id: &str) -> Result<Vec<Host>> {
        let mut chain = Vec::new();
        let mut seen = vec![id.to_string()];
        let mut next = self.effective(self.get(id)?)?.jump_host_id;
        while let Some(jid) = next {
            if seen.contains(&jid) {
                return Err(Error::coded("hosts.jump_loop", "jump hosts form a loop"));
            }
            if chain.len() >= 8 {
                return Err(Error::coded("hosts.jump_too_many", "too many jump hosts"));
            }
            seen.push(jid.clone());
            let j = self.effective(self.get(&jid)?)?;
            next = j.jump_host_id.clone();
            chain.push(j);
        }
        chain.reverse();
        Ok(chain)
    }

    /// Builds a connection target with saved secrets and the jump chain.
    pub fn target(&self, id: &str, vault: &Vault) -> Result<Target> {
        let h = self.effective(self.get(id)?)?;
        let mut t = host_target(&h, vault);
        t.jumps = self
            .jump_chain(id)?
            .iter()
            .map(|j| host_target(j, vault))
            .collect();
        Ok(t)
    }

    /// After a vault reset no secrets exist any more.
    pub fn clear_secret_flags(&self) -> Result<()> {
        let db = self.db.lock().unwrap();
        db.execute(
            "UPDATE hosts SET password_saved = 0, passphrase_saved = 0",
            [],
        )
        .map_err(other)?;
        Ok(())
    }

    /// Whether connecting to `id` (or through its jump hosts) would use saved secrets.
    pub fn uses_secrets(&self, id: &str) -> Result<bool> {
        let h = self.get(id)?;
        Ok(std::iter::once(h)
            .chain(self.jump_chain(id)?)
            .any(|h| h.password_saved || h.passphrase_saved))
    }
}

pub fn current_user() -> String {
    std::env::var("USER")
        .or_else(|_| std::env::var("USERNAME"))
        .unwrap_or_else(|_| "root".into())
}

/// Saved secrets are filled in only while the vault is unlocked.
fn host_target(h: &Host, vault: &Vault) -> Target {
    Target {
        host: h.host.clone(),
        port: h.port,
        user: if h.user.is_empty() {
            current_user()
        } else {
            h.user.clone()
        },
        creds: Credentials {
            method: h.auth,
            password: h
                .password_saved
                .then(|| secrets::get(vault, &h.id, SecretKind::Password))
                .flatten(),
            key_path: h.key_path.as_ref().map(Into::into),
            passphrase: h
                .passphrase_saved
                .then(|| secrets::get(vault, &h.id, SecretKind::Passphrase))
                .flatten(),
        },
        jumps: Vec::new(),
        known_hosts: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn host(name: &str) -> Host {
        Host {
            id: String::new(),
            name: name.into(),
            group: "g".into(),
            host: format!("{name}.example.com"),
            port: 22,
            user: "me".into(),
            auth: AuthMethod::Auto,
            key_path: None,
            jump_host_id: None,
            color: None,
            notes: String::new(),
            password_saved: false,
            passphrase_saved: false,
            last_used: None,
            position: 0,
            kind: "ssh".into(),
            options: serde_json::json!({}),
            favorite: false,
        }
    }

    #[test]
    fn crud_and_jump_chain() {
        let s = HostStore::in_memory().unwrap();
        let a = s.save(host("a")).unwrap();
        let mut b = host("b");
        b.jump_host_id = Some(a.id.clone());
        let b = s.save(b).unwrap();
        let mut c = host("c");
        c.jump_host_id = Some(b.id.clone());
        c.auth = AuthMethod::Key;
        let c = s.save(c).unwrap();

        assert_eq!(s.list().unwrap().len(), 3);
        let vault = Vault::new(std::env::temp_dir().join("orbit-no-vault.json"));
        let t = s.target(&c.id, &vault).unwrap();
        assert_eq!(t.host, "c.example.com");
        assert_eq!(t.creds.method, AuthMethod::Key);
        let jumps: Vec<_> = t.jumps.iter().map(|j| j.host.as_str()).collect();
        assert_eq!(jumps, ["a.example.com", "b.example.com"]);

        // a -> c would close a loop.
        let mut a2 = a.clone();
        a2.jump_host_id = Some(c.id.clone());
        assert!(s.save(a2).is_err());
        assert_eq!(
            s.get(&a.id).unwrap().jump_host_id,
            None,
            "rejected edit is not stored"
        );

        s.delete(&b.id).unwrap();
        assert_eq!(s.get(&c.id).unwrap().jump_host_id, None);
    }

    #[test]
    fn favorite_survives_edits() {
        let s = HostStore::in_memory().unwrap();
        let a = s.save(host("a")).unwrap();
        s.set_favorite(&a.id, true).unwrap();
        let mut edited = s.get(&a.id).unwrap();
        assert!(edited.favorite);
        // The editor sends what it has; a save does not change the flag.
        edited.name = "renamed".into();
        edited.favorite = false;
        s.save(edited).unwrap();
        assert!(s.get(&a.id).unwrap().favorite);
        s.set_favorite(&a.id, false).unwrap();
        assert!(!s.get(&a.id).unwrap().favorite);
    }

    #[test]
    fn rejects_empty() {
        let s = HostStore::in_memory().unwrap();
        assert!(s.save(host("")).is_err());
    }
}

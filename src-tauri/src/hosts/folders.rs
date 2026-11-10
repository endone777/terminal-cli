//! Folders of saved hosts. A host's `group` is its folder path
//! ("Work/Client A/prod"); this table adds empty folders, colors, collapsed
//! state, order and defaults that hosts inside inherit when they connect.

use rusqlite::{params, OptionalExtension, Row};
use serde::{Deserialize, Serialize};

use super::store::{Host, HostStore};
use crate::error::{other, Error, Result};

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Folder {
    pub path: String,
    pub color: Option<String>,
    pub collapsed: bool,
    pub position: i64,
    /// Defaults for hosts inside (and in subfolders) that leave them empty.
    pub user: String,
    pub port: Option<u16>,
    pub key_path: Option<String>,
    pub jump_host_id: Option<String>,
    /// A named icon ("server", "database"…); none means a plain folder.
    pub icon: Option<String>,
}

pub const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS folders (
    path         TEXT PRIMARY KEY,
    color        TEXT,
    collapsed    INTEGER NOT NULL DEFAULT 0,
    position     INTEGER NOT NULL DEFAULT 0,
    user         TEXT NOT NULL DEFAULT '',
    port         INTEGER,
    key_path     TEXT,
    jump_host_id TEXT
);
";

/// " Work / Client A //prod " → "Work/Client A/prod".
pub fn normalize(path: &str) -> String {
    path.split('/')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("/")
}

/// "a/b/c" → ["a", "a/b", "a/b/c"].
fn ancestors(path: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    for part in path.split('/').filter(|s| !s.is_empty()) {
        if !cur.is_empty() {
            cur.push('/');
        }
        cur.push_str(part);
        out.push(cur.clone());
    }
    out
}

fn parent(path: &str) -> &str {
    path.rfind('/').map(|i| &path[..i]).unwrap_or("")
}

/// `path` moved from under `old` to under `new` ("old" itself → "new").
fn rebase(path: &str, old: &str, new: &str) -> Option<String> {
    if path == old {
        return Some(new.to_string());
    }
    let rest = path.strip_prefix(old)?.strip_prefix('/')?;
    Some(if new.is_empty() {
        rest.to_string()
    } else {
        format!("{new}/{rest}")
    })
}

fn from_row(r: &Row) -> rusqlite::Result<Folder> {
    Ok(Folder {
        path: r.get(0)?,
        color: r.get(1)?,
        collapsed: r.get(2)?,
        position: r.get(3)?,
        user: r.get(4)?,
        port: r.get(5)?,
        key_path: r.get(6)?,
        jump_host_id: r.get(7)?,
        icon: r.get(8)?,
    })
}

const COLUMNS: &str = "path, color, collapsed, position, user, port, key_path, jump_host_id, icon";

/// Columns added after the folders table first shipped.
pub fn migrate(db: &rusqlite::Connection) -> Result<()> {
    let has_icon = db
        .prepare("SELECT 1 FROM pragma_table_info('folders') WHERE name = 'icon'")
        .and_then(|mut st| st.exists([]))
        .map_err(other)?;
    if !has_icon {
        db.execute_batch("ALTER TABLE folders ADD COLUMN icon TEXT")
            .map_err(other)?;
    }
    Ok(())
}

impl HostStore {
    /// Every folder: stored ones plus those only implied by host paths (and their parents).
    pub fn folders(&self) -> Result<Vec<Folder>> {
        let mut stored: Vec<Folder> = {
            let db = self.db.lock().unwrap();
            let mut stmt = db
                .prepare(&format!("SELECT {COLUMNS} FROM folders"))
                .map_err(other)?;
            let rows = stmt.query_map([], from_row).map_err(other)?;
            rows.collect::<rusqlite::Result<_>>().map_err(other)?
        };
        let mut paths: Vec<String> = stored.iter().map(|f| f.path.clone()).collect();
        for h in self.list()? {
            for p in ancestors(&h.group) {
                if !paths.contains(&p) {
                    paths.push(p.clone());
                    stored.push(Folder {
                        path: p,
                        ..Default::default()
                    });
                }
            }
        }
        // Parents of stored folders exist too.
        for f in stored.clone() {
            for p in ancestors(parent(&f.path)) {
                if !paths.contains(&p) {
                    paths.push(p.clone());
                    stored.push(Folder {
                        path: p,
                        ..Default::default()
                    });
                }
            }
        }
        stored.sort_by(|a, b| {
            (a.position, a.path.to_lowercase()).cmp(&(b.position, b.path.to_lowercase()))
        });
        Ok(stored)
    }

    fn folder(&self, path: &str) -> Result<Option<Folder>> {
        let db = self.db.lock().unwrap();
        db.query_row(
            &format!("SELECT {COLUMNS} FROM folders WHERE path = ?1"),
            [path],
            from_row,
        )
        .optional()
        .map_err(other)
    }

    /// Creates or updates a folder (by path).
    pub fn save_folder(&self, mut f: Folder) -> Result<Folder> {
        f.path = normalize(&f.path);
        if f.path.is_empty() {
            return Err(Error::coded(
                "folders.name_required",
                "the folder needs a name",
            ));
        }
        let db = self.db.lock().unwrap();
        db.execute(
            &format!(
                "INSERT INTO folders ({COLUMNS}) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
                 ON CONFLICT(path) DO UPDATE SET color = excluded.color, collapsed = excluded.collapsed,
                   position = excluded.position, user = excluded.user, port = excluded.port,
                   key_path = excluded.key_path, jump_host_id = excluded.jump_host_id,
                   icon = excluded.icon"
            ),
            params![
                f.path,
                f.color,
                f.collapsed,
                f.position,
                f.user.trim(),
                f.port,
                f.key_path.as_deref().filter(|s| !s.is_empty()),
                f.jump_host_id.as_deref().filter(|s| !s.is_empty()),
                f.icon.as_deref().filter(|s| !s.is_empty()),
            ],
        )
        .map_err(other)?;
        Ok(f)
    }

    /// Renames or moves a folder with everything inside it.
    pub fn move_folder(&self, old: &str, new: &str) -> Result<()> {
        let (old, new) = (normalize(old), normalize(new));
        if old.is_empty() || new.is_empty() || old == new {
            return Ok(());
        }
        if rebase(&new, &old, "").is_some() {
            return Err(Error::coded(
                "folders.into_itself",
                "a folder cannot go inside itself",
            ));
        }
        if self.folders()?.iter().any(|f| f.path == new) {
            return Err(Error::coded_arg(
                "folders.exists",
                new.clone(),
                "the folder already exists",
            ));
        }
        self.rebase_all(&old, &new)
    }

    /// Deletes a folder; its hosts and subfolders move up to its parent.
    pub fn delete_folder(&self, path: &str) -> Result<()> {
        let path = normalize(path);
        if path.is_empty() {
            return Ok(());
        }
        {
            let db = self.db.lock().unwrap();
            db.execute("DELETE FROM folders WHERE path = ?1", [&path])
                .map_err(other)?;
        }
        let up = parent(&path).to_string();
        // Children keep their names one level up; a clash merges into the existing folder.
        let mut db = self.db.lock().unwrap();
        let tx = db.transaction().map_err(other)?;
        {
            let folders: Vec<String> = tx
                .prepare("SELECT path FROM folders")
                .and_then(|mut s| s.query_map([], |r| r.get(0))?.collect())
                .map_err(other)?;
            for p in folders {
                if let Some(np) = rebase(&p, &path, &up) {
                    tx.execute(
                        "DELETE FROM folders WHERE path = ?2 AND ?1 <> ?2",
                        params![p, np],
                    )
                    .map_err(other)?;
                    tx.execute(
                        "UPDATE folders SET path = ?2 WHERE path = ?1",
                        params![p, np],
                    )
                    .map_err(other)?;
                }
            }
            let hosts: Vec<(String, String)> = tx
                .prepare("SELECT id, grp FROM hosts")
                .and_then(|mut s| s.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect())
                .map_err(other)?;
            for (id, grp) in hosts {
                if let Some(ng) = rebase(&grp, &path, &up) {
                    tx.execute("UPDATE hosts SET grp = ?2 WHERE id = ?1", params![id, ng])
                        .map_err(other)?;
                }
            }
        }
        tx.commit().map_err(other)
    }

    fn rebase_all(&self, old: &str, new: &str) -> Result<()> {
        let mut db = self.db.lock().unwrap();
        let tx = db.transaction().map_err(other)?;
        {
            let folders: Vec<String> = tx
                .prepare("SELECT path FROM folders")
                .and_then(|mut s| s.query_map([], |r| r.get(0))?.collect())
                .map_err(other)?;
            for p in folders {
                if let Some(np) = rebase(&p, old, new) {
                    tx.execute(
                        "UPDATE folders SET path = ?2 WHERE path = ?1",
                        params![p, np],
                    )
                    .map_err(other)?;
                }
            }
            let hosts: Vec<(String, String)> = tx
                .prepare("SELECT id, grp FROM hosts")
                .and_then(|mut s| s.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect())
                .map_err(other)?;
            for (id, grp) in hosts {
                if let Some(ng) = rebase(&grp, old, new) {
                    tx.execute("UPDATE hosts SET grp = ?2 WHERE id = ?1", params![id, ng])
                        .map_err(other)?;
                }
            }
        }
        tx.commit().map_err(other)
    }

    /// Orders folders that share a parent (drag and drop); unknown ones get a row.
    pub fn arrange_folders(&self, paths: &[String]) -> Result<()> {
        let mut db = self.db.lock().unwrap();
        let tx = db.transaction().map_err(other)?;
        for (i, p) in paths.iter().enumerate() {
            let p = normalize(p);
            tx.execute(
                "INSERT INTO folders (path, position) VALUES (?1, ?2)
                 ON CONFLICT(path) DO UPDATE SET position = excluded.position",
                params![p, i as i64],
            )
            .map_err(other)?;
        }
        tx.commit().map_err(other)
    }

    /// Puts hosts into `folder` in the given order (drag and drop).
    pub fn arrange_hosts(&self, folder: &str, ids: &[String]) -> Result<()> {
        let folder = normalize(folder);
        let mut db = self.db.lock().unwrap();
        let tx = db.transaction().map_err(other)?;
        for (i, id) in ids.iter().enumerate() {
            tx.execute(
                "UPDATE hosts SET grp = ?2, position = ?3 WHERE id = ?1",
                params![id, folder, i as i64],
            )
            .map_err(other)?;
        }
        tx.commit().map_err(other)
    }

    /// The host with empty fields filled from its folders, nearest first:
    /// user, key, jump host, and the port when the host keeps the default 22.
    pub fn effective(&self, mut h: Host) -> Result<Host> {
        for path in ancestors(&h.group).into_iter().rev() {
            let Some(f) = self.folder(&path)? else {
                continue;
            };
            if h.user.is_empty() && !f.user.is_empty() {
                h.user = f.user;
            }
            if h.key_path.is_none() && f.key_path.is_some() {
                h.key_path = f.key_path;
            }
            if h.jump_host_id.is_none() && f.jump_host_id.as_deref().is_some_and(|j| j != h.id) {
                h.jump_host_id = f.jump_host_id;
            }
            if h.port == 22 {
                if let Some(p) = f.port {
                    h.port = p;
                }
            }
        }
        Ok(h)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ssh::auth::AuthMethod;
    use crate::vault::Vault;

    fn host(name: &str, group: &str) -> Host {
        Host {
            id: String::new(),
            name: name.into(),
            group: group.into(),
            host: format!("{name}.example.com"),
            port: 22,
            user: String::new(),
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
            favorite: false,
            options: serde_json::json!({}),
        }
    }

    fn paths(s: &HostStore) -> Vec<String> {
        s.folders().unwrap().into_iter().map(|f| f.path).collect()
    }

    #[test]
    fn folders_from_hosts_and_table() {
        let s = HostStore::in_memory().unwrap();
        s.save(host("a", "Work/Client A/prod")).unwrap();
        s.save_folder(Folder {
            path: " Lab // empty ".into(),
            ..Default::default()
        })
        .unwrap();
        let mut p = paths(&s);
        p.sort();
        assert_eq!(
            p,
            [
                "Lab",
                "Lab/empty",
                "Work",
                "Work/Client A",
                "Work/Client A/prod"
            ]
        );
        assert!(s.save_folder(Folder::default()).is_err());
    }

    #[test]
    fn move_rename_and_delete() {
        let s = HostStore::in_memory().unwrap();
        let a = s.save(host("a", "Work/Client A/prod")).unwrap();
        let b = s.save(host("b", "Work/Client A")).unwrap();
        let c = s.save(host("c", "Work/Client AB")).unwrap();
        s.save_folder(Folder {
            path: "Work/Client A/prod".into(),
            color: Some("#f00".into()),
            ..Default::default()
        })
        .unwrap();

        // Rename moves hosts and subfolders, not the look-alike "Client AB".
        s.move_folder("Work/Client A", "Clients/A").unwrap();
        assert_eq!(s.get(&a.id).unwrap().group, "Clients/A/prod");
        assert_eq!(s.get(&b.id).unwrap().group, "Clients/A");
        assert_eq!(s.get(&c.id).unwrap().group, "Work/Client AB");
        let prod = s
            .folders()
            .unwrap()
            .into_iter()
            .find(|f| f.path == "Clients/A/prod")
            .unwrap();
        assert_eq!(
            prod.color.as_deref(),
            Some("#f00"),
            "settings travel with the folder"
        );

        assert_eq!(
            s.move_folder("Clients", "Clients/A/x").unwrap_err().code(),
            Some("folders.into_itself")
        );
        assert_eq!(
            s.move_folder("Clients/A", "Work").unwrap_err().code(),
            Some("folders.exists")
        );

        // Deleting "Clients/A" lifts its contents to "Clients".
        s.delete_folder("Clients/A").unwrap();
        assert_eq!(s.get(&a.id).unwrap().group, "Clients/prod");
        assert_eq!(s.get(&b.id).unwrap().group, "Clients");
        assert!(paths(&s).contains(&"Clients/prod".to_string()));
        assert!(!paths(&s).iter().any(|p| p.starts_with("Clients/A")));
    }

    #[test]
    fn arrange_and_inherit() {
        let s = HostStore::in_memory().unwrap();
        let jump = s.save(host("jump", "")).unwrap();
        let a = s.save(host("a", "")).unwrap();
        let mut b = host("b", "Prod");
        b.user = "admin".into();
        b.port = 2200;
        let b = s.save(b).unwrap();
        s.arrange_hosts("Prod/web", &[b.id.clone(), a.id.clone()])
            .unwrap();
        let listed: Vec<_> = s
            .list()
            .unwrap()
            .into_iter()
            .filter(|h| h.group == "Prod/web")
            .map(|h| h.name)
            .collect();
        assert_eq!(listed, ["b", "a"], "order kept");

        s.save_folder(Folder {
            path: "Prod".into(),
            user: "deploy".into(),
            port: Some(2222),
            jump_host_id: Some(jump.id.clone()),
            ..Default::default()
        })
        .unwrap();
        s.save_folder(Folder {
            path: "Prod/web".into(),
            user: "www".into(),
            ..Default::default()
        })
        .unwrap();
        let vault = Vault::new(std::env::temp_dir().join("orbit-no-vault.json"));
        // Nearest folder wins for the user; the port comes from "Prod".
        let t = s.target(&a.id, &vault).unwrap();
        assert_eq!((t.user.as_str(), t.port), ("www", 2222));
        assert_eq!(t.jumps.len(), 1, "jump host inherited");
        // The host's own values stay.
        let t = s.target(&b.id, &vault).unwrap();
        assert_eq!((t.user.as_str(), t.port), ("admin", 2200));
        // The jump host itself does not jump through itself.
        s.arrange_hosts("Prod", std::slice::from_ref(&jump.id))
            .unwrap();
        assert!(s.target(&jump.id, &vault).unwrap().jumps.is_empty());
    }

    #[test]
    fn orders_folders_and_keeps_icons() {
        let s = HostStore::in_memory().unwrap();
        s.save(host("a", "B")).unwrap();
        s.save_folder(Folder {
            path: "A".into(),
            icon: Some("database".into()),
            ..Default::default()
        })
        .unwrap();
        s.save_folder(Folder {
            path: "C".into(),
            ..Default::default()
        })
        .unwrap();
        s.arrange_folders(&["C".into(), "A".into(), "B".into()])
            .unwrap();
        let top: Vec<_> = s
            .folders()
            .unwrap()
            .into_iter()
            .filter(|f| !f.path.contains('/'))
            .collect();
        assert_eq!(
            top.iter().map(|f| f.path.as_str()).collect::<Vec<_>>(),
            ["C", "A", "B"]
        );
        assert_eq!(
            top[1].icon.as_deref(),
            Some("database"),
            "arranging keeps settings"
        );
    }
}

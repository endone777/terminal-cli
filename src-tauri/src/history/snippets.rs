//! User snippets: saved commands with a name, description and tags.

use std::path::Path;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

use crate::error::{other, Error, Result};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Snippet {
    #[serde(default)]
    pub id: String,
    pub name: String,
    pub command: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub uses: u32,
    /// Descriptions, defaults and choices of the {{placeholders}}.
    #[serde(default)]
    pub args: Vec<SnippetArg>,
}

/// A {{placeholder}} of a snippet: what it means and where its values come from.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct SnippetArg {
    pub name: String,
    pub description: String,
    pub default: String,
    /// Fixed choices.
    pub options: Vec<String>,
    /// A shell command listing the choices, one per line (run where the snippet is used).
    pub source: String,
}

pub struct SnippetStore {
    db: Mutex<Connection>,
}

impl SnippetStore {
    pub fn open(path: &Path) -> Result<Self> {
        let db = Connection::open(path).map_err(other)?;
        db.busy_timeout(std::time::Duration::from_secs(2))
            .map_err(other)?;
        Self::init(db)
    }

    pub fn in_memory() -> Result<Self> {
        Self::init(Connection::open_in_memory().map_err(other)?)
    }

    fn init(db: Connection) -> Result<Self> {
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS snippets (
                id TEXT PRIMARY KEY, name TEXT NOT NULL, command TEXT NOT NULL,
                description TEXT NOT NULL DEFAULT '', tags TEXT NOT NULL DEFAULT '',
                uses INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL)",
        )
        .map_err(other)?;
        // Added later: argument descriptions as JSON.
        let has_args = db
            .prepare("SELECT 1 FROM pragma_table_info('snippets') WHERE name = 'args'")
            .and_then(|mut st| st.exists([]))
            .map_err(other)?;
        if !has_args {
            db.execute_batch("ALTER TABLE snippets ADD COLUMN args TEXT NOT NULL DEFAULT '[]'")
                .map_err(other)?;
        }
        Ok(Self { db: Mutex::new(db) })
    }

    pub fn list(&self) -> Result<Vec<Snippet>> {
        let db = self.db.lock().unwrap();
        let mut stmt = db
            .prepare("SELECT id, name, command, description, tags, uses, args FROM snippets ORDER BY uses DESC, name COLLATE NOCASE")
            .map_err(other)?;
        let rows = stmt
            .query_map([], |r| {
                let tags: String = r.get(4)?;
                Ok(Snippet {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    command: r.get(2)?,
                    description: r.get(3)?,
                    tags: tags
                        .split(',')
                        .map(str::trim)
                        .filter(|t| !t.is_empty())
                        .map(String::from)
                        .collect(),
                    uses: r.get(5)?,
                    args: serde_json::from_str(&r.get::<_, String>(6)?).unwrap_or_default(),
                })
            })
            .map_err(other)?;
        rows.collect::<rusqlite::Result<_>>().map_err(other)
    }

    pub fn save(&self, mut s: Snippet) -> Result<Snippet> {
        if s.command.trim().is_empty() {
            return Err(Error::coded("snippets.required", "the command is required"));
        }
        if s.name.trim().is_empty() {
            s.name = s
                .command
                .lines()
                .next()
                .unwrap_or_default()
                .chars()
                .take(60)
                .collect();
        }
        if s.id.is_empty() {
            s.id = uuid::Uuid::new_v4().to_string();
        }
        let created = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0);
        // Only arguments the command still uses, and only if they say something.
        s.args.retain(|a| {
            s.command.contains(&format!("{{{{{}}}}}", a.name))
                && !(a.description.trim().is_empty()
                    && a.default.is_empty()
                    && a.options.is_empty()
                    && a.source.trim().is_empty())
        });
        let args = serde_json::to_string(&s.args).map_err(other)?;
        let db = self.db.lock().unwrap();
        db.execute(
            "INSERT INTO snippets (id, name, command, description, tags, created_at, args) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(id) DO UPDATE SET name = excluded.name, command = excluded.command,
               description = excluded.description, tags = excluded.tags, args = excluded.args",
            params![s.id, s.name.trim(), s.command.trim_end(), s.description.trim(), s.tags.join(","), created, args],
        )
        .map_err(other)?;
        Ok(s)
    }

    pub fn delete(&self, id: &str) -> Result<()> {
        let db = self.db.lock().unwrap();
        db.execute("DELETE FROM snippets WHERE id = ?1", [id])
            .map_err(other)?;
        Ok(())
    }

    pub fn mark_used(&self, id: &str) -> Result<()> {
        let db = self.db.lock().unwrap();
        db.execute("UPDATE snippets SET uses = uses + 1 WHERE id = ?1", [id])
            .map_err(other)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crud() {
        let s = SnippetStore::in_memory().unwrap();
        let a = s
            .save(Snippet {
                id: String::new(),
                name: String::new(),
                command: "docker ps -a".into(),
                description: "все контейнеры".into(),
                tags: vec!["docker".into()],
                uses: 0,
                args: vec![],
            })
            .unwrap();
        assert_eq!(a.name, "docker ps -a", "name defaults to the command");
        s.mark_used(&a.id).unwrap();
        let list = s.list().unwrap();
        assert_eq!(list[0].uses, 1);
        assert_eq!(list[0].tags, ["docker"]);
        s.delete(&a.id).unwrap();
        assert!(s.list().unwrap().is_empty());
        assert!(s
            .save(Snippet {
                id: String::new(),
                name: "x".into(),
                command: " ".into(),
                description: String::new(),
                tags: vec![],
                uses: 0,
                args: vec![],
            })
            .is_err());
    }

    #[test]
    fn keeps_argument_descriptions() {
        let s = SnippetStore::in_memory().unwrap();
        let arg = |name: &str, source: &str| SnippetArg {
            name: name.into(),
            description: "d".into(),
            source: source.into(),
            ..Default::default()
        };
        let saved = s
            .save(Snippet {
                id: String::new(),
                name: "checkout".into(),
                command: "git checkout {{branch}}".into(),
                description: String::new(),
                tags: vec![],
                uses: 0,
                // `gone` is not in the command any more; `empty` says nothing.
                args: vec![
                    arg("branch", "git branch"),
                    arg("gone", "x"),
                    SnippetArg {
                        name: "empty".into(),
                        ..Default::default()
                    },
                ],
            })
            .unwrap();
        assert_eq!(saved.args.len(), 1);
        let listed = s.list().unwrap();
        assert_eq!(listed[0].args, vec![arg("branch", "git branch")]);
    }

    #[test]
    fn migrates_old_snippets() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(
            "CREATE TABLE snippets (id TEXT PRIMARY KEY, name TEXT NOT NULL, command TEXT NOT NULL,
                description TEXT NOT NULL DEFAULT '', tags TEXT NOT NULL DEFAULT '',
                uses INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
             INSERT INTO snippets (id, name, command, created_at) VALUES ('a', 'ls', 'ls -la', 1);",
        )
        .unwrap();
        let s = SnippetStore::init(db).unwrap();
        assert_eq!(s.list().unwrap()[0].args, vec![]);
    }
}

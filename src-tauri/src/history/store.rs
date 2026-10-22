//! Command history with frecency ranking, kept per scope ("local" or a server).

use std::path::Path;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection};
use serde::Serialize;

use crate::error::{other, Result};

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HistoryItem {
    pub command: String,
    pub count: u32,
    pub last_used: i64,
    pub score: f64,
}

/// A history entry with the result of its last run, for the history browser.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    pub scope: String,
    pub command: String,
    pub cwd: String,
    pub count: u32,
    pub last_used: i64,
    /// Exit code of the last run; None when unknown (imported, no integration).
    pub last_code: Option<i32>,
    pub last_duration_ms: Option<i64>,
    pub ok_count: u32,
    pub fail_count: u32,
}

/// Filters of the history browser.
#[derive(Debug, Clone, Default, serde::Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct BrowseQuery {
    /// Words that must all appear in the command (any order, case-insensitive).
    pub text: String,
    /// Only these scopes; empty means every scope.
    pub scopes: Vec<String>,
    /// Only commands whose last run succeeded.
    pub only_ok: bool,
    /// Only commands last run in this folder.
    pub cwd: String,
    pub limit: usize,
}

pub struct HistoryStore {
    db: Mutex<Connection>,
}

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS history (
    scope     TEXT NOT NULL,
    command   TEXT NOT NULL,
    cwd       TEXT NOT NULL DEFAULT '',
    count     INTEGER NOT NULL DEFAULT 1,
    last_used INTEGER NOT NULL,
    PRIMARY KEY (scope, command)
);
CREATE INDEX IF NOT EXISTS history_recent ON history (scope, last_used DESC);
";

/// Columns added after the first release, created on open when missing.
const COLUMNS: [(&str, &str); 4] = [
    ("last_code", "INTEGER"),
    ("last_duration_ms", "INTEGER"),
    ("ok_count", "INTEGER NOT NULL DEFAULT 0"),
    ("fail_count", "INTEGER NOT NULL DEFAULT 0"),
];

/// Escapes LIKE wildcards so user input matches literally.
fn like_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    for c in s.chars() {
        if matches!(c, '%' | '_' | '\\') {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

fn like_prefix(s: &str) -> String {
    like_escape(s) + "%"
}

/// Frecency: use count weighted by recency, with a bonus for the same directory.
pub fn score(count: u32, last_used: i64, same_cwd: bool, now: i64) -> f64 {
    let age = (now - last_used).max(0);
    let recency = match age {
        a if a < 3600 => 4.0,
        a if a < 86_400 => 2.0,
        a if a < 7 * 86_400 => 1.0,
        a if a < 30 * 86_400 => 0.5,
        _ => 0.25,
    };
    let base = (count as f64).ln_1p() + 1.0;
    base * recency * if same_cwd { 1.5 } else { 1.0 }
}

impl HistoryStore {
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
        db.execute_batch(SCHEMA).map_err(other)?;
        let existing: Vec<String> = db
            .prepare("SELECT name FROM pragma_table_info('history')")
            .and_then(|mut st| st.query_map([], |r| r.get(0))?.collect())
            .map_err(other)?;
        for (name, ty) in COLUMNS {
            if !existing.iter().any(|c| c == name) {
                db.execute_batch(&format!("ALTER TABLE history ADD COLUMN {name} {ty}"))
                    .map_err(other)?;
            }
        }
        Ok(Self { db: Mutex::new(db) })
    }

    /// Stores how a run of `command` ended (from shell integration).
    pub fn record_result(
        &self,
        scope: &str,
        command: &str,
        cwd: &str,
        code: i32,
        duration_ms: i64,
    ) -> Result<()> {
        let command = command.trim();
        if command.is_empty() || command.len() > 2000 {
            return Ok(());
        }
        let (ok, fail) = if code == 0 { (1, 0) } else { (0, 1) };
        let db = self.db.lock().unwrap();
        db.execute(
            "INSERT INTO history (scope, command, cwd, count, last_used, last_code, last_duration_ms, ok_count, fail_count)
             VALUES (?1, ?2, ?3, 1, ?4, ?5, ?6, ?7, ?8)
             ON CONFLICT(scope, command) DO UPDATE SET last_code = ?5, last_duration_ms = ?6,
                 ok_count = ok_count + ?7, fail_count = fail_count + ?8,
                 cwd = CASE WHEN ?3 = '' THEN cwd ELSE ?3 END",
            params![scope, command, cwd, now(), code, duration_ms, ok, fail],
        )
        .map_err(other)?;
        Ok(())
    }

    /// The history browser: newest first, filtered by words, scope, result and folder.
    pub fn browse(&self, q: &BrowseQuery) -> Result<Vec<HistoryEntry>> {
        let mut sql = String::from(
            "SELECT scope, command, cwd, count, last_used, last_code, last_duration_ms, ok_count, fail_count
             FROM history WHERE 1 = 1",
        );
        let mut args: Vec<String> = Vec::new();
        for word in q.text.split_whitespace().take(8) {
            args.push(format!("%{}%", like_escape(word)));
            sql += &format!(" AND command LIKE ?{} ESCAPE '\\'", args.len());
        }
        if !q.scopes.is_empty() {
            let marks: Vec<String> = q
                .scopes
                .iter()
                .map(|s| {
                    args.push(s.clone());
                    format!("?{}", args.len())
                })
                .collect();
            sql += &format!(" AND scope IN ({})", marks.join(","));
        }
        if q.only_ok {
            sql += " AND last_code = 0";
        }
        if !q.cwd.is_empty() {
            args.push(q.cwd.clone());
            sql += &format!(" AND cwd = ?{}", args.len());
        }
        let limit = if q.limit == 0 { 200 } else { q.limit.min(2000) };
        sql += &format!(" ORDER BY last_used DESC LIMIT {limit}");
        let db = self.db.lock().unwrap();
        let mut stmt = db.prepare(&sql).map_err(other)?;
        let rows = stmt
            .query_map(rusqlite::params_from_iter(args.iter()), |r| {
                Ok(HistoryEntry {
                    scope: r.get(0)?,
                    command: r.get(1)?,
                    cwd: r.get(2)?,
                    count: r.get(3)?,
                    last_used: r.get(4)?,
                    last_code: r.get(5)?,
                    last_duration_ms: r.get(6)?,
                    ok_count: r.get(7)?,
                    fail_count: r.get(8)?,
                })
            })
            .map_err(other)?;
        rows.collect::<rusqlite::Result<_>>().map_err(other)
    }

    pub fn record(&self, scope: &str, command: &str, cwd: &str) -> Result<()> {
        let command = command.trim();
        // A leading space hides a command from history, as in bash/zsh.
        if command.is_empty() || command.len() > 2000 {
            return Ok(());
        }
        let db = self.db.lock().unwrap();
        db.execute(
            "INSERT INTO history (scope, command, cwd, count, last_used) VALUES (?1, ?2, ?3, 1, ?4)
             ON CONFLICT(scope, command) DO UPDATE SET count = count + 1, last_used = ?4, cwd = ?3",
            params![scope, command, cwd, now()],
        )
        .map_err(other)?;
        Ok(())
    }

    /// Adds imported commands without touching ones already known. Older entries
    /// get older timestamps so the file order is kept as a weak recency signal.
    pub fn import(&self, scope: &str, commands: &[String]) -> Result<usize> {
        let mut db = self.db.lock().unwrap();
        let tx = db.transaction().map_err(other)?;
        let base = now() - 30 * 86_400;
        let mut added = 0;
        {
            let mut stmt = tx
                .prepare(
                    "INSERT OR IGNORE INTO history (scope, command, last_used) VALUES (?1, ?2, ?3)",
                )
                .map_err(other)?;
            let n = commands.len() as i64;
            for (i, c) in commands.iter().enumerate() {
                added += stmt
                    .execute(params![scope, c, base - (n - i as i64)])
                    .map_err(other)?;
            }
        }
        tx.commit().map_err(other)?;
        Ok(added)
    }

    /// Best matches for a typed prefix (empty prefix: most relevant overall).
    pub fn search(
        &self,
        scope: &str,
        prefix: &str,
        cwd: &str,
        limit: usize,
    ) -> Result<Vec<HistoryItem>> {
        let db = self.db.lock().unwrap();
        let mut stmt = db
            .prepare(
                "SELECT command, count, last_used, cwd FROM history
                 WHERE scope = ?1 AND command LIKE ?2 ESCAPE '\\' AND command <> ?3
                 ORDER BY last_used DESC LIMIT 500",
            )
            .map_err(other)?;
        let t = now();
        let rows = stmt
            .query_map(params![scope, like_prefix(prefix), prefix], |r| {
                let (command, count, last_used, row_cwd): (String, u32, i64, String) =
                    (r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?);
                let s = score(count, last_used, !cwd.is_empty() && row_cwd == cwd, t);
                Ok(HistoryItem {
                    command,
                    count,
                    last_used,
                    score: s,
                })
            })
            .map_err(other)?;
        let mut items: Vec<HistoryItem> = rows.collect::<rusqlite::Result<_>>().map_err(other)?;
        items.sort_by(|a, b| b.score.total_cmp(&a.score));
        items.truncate(limit);
        Ok(items)
    }

    pub fn delete(&self, scope: &str, command: &str) -> Result<()> {
        let db = self.db.lock().unwrap();
        db.execute(
            "DELETE FROM history WHERE scope = ?1 AND command = ?2",
            params![scope, command],
        )
        .map_err(other)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn records_and_ranks() {
        let s = HistoryStore::in_memory().unwrap();
        s.import("local", &["git stash".into(), "git status".into()])
            .unwrap();
        for _ in 0..3 {
            s.record("local", "git pull", "/repo").unwrap();
        }
        s.record("local", "git push", "/other").unwrap();
        s.record("ssh:web", "git log", "").unwrap();

        let hits = s.search("local", "git p", "/repo", 10).unwrap();
        assert_eq!(hits[0].command, "git pull", "frequent + same cwd first");
        assert_eq!(hits.len(), 2);
        // Imported (old) entries rank below fresh ones but are found.
        let all = s.search("local", "git", "", 10).unwrap();
        assert_eq!(all.last().unwrap().command, "git stash");
        assert!(
            all.iter().all(|h| h.command != "git log"),
            "scopes are separate"
        );
        // Exact input is not suggested back; LIKE wildcards are literal.
        assert!(s.search("local", "git pull", "", 10).unwrap().is_empty());
        assert!(s.search("local", "git%", "", 10).unwrap().is_empty());
        // Re-import does not duplicate or reset counts.
        assert_eq!(s.import("local", &["git pull".into()]).unwrap(), 0);
        assert_eq!(s.search("local", "git pu", "", 1).unwrap()[0].count, 3);
    }

    #[test]
    fn browses_with_results_and_filters() {
        let s = HistoryStore::in_memory().unwrap();
        s.import("local", &["make test".into()]).unwrap();
        s.record("local", "cargo build", "/repo").unwrap();
        s.record_result("local", "cargo build", "/repo", 101, 2500)
            .unwrap();
        s.record("local", "cargo build --release", "/repo").unwrap();
        s.record_result("local", "cargo build --release", "/repo", 0, 90_000)
            .unwrap();
        s.record_result("ssh:host:1", "cargo build", "/srv", 0, 10)
            .unwrap();

        let all = |q: BrowseQuery| s.browse(&q).unwrap();
        let cmds = |v: Vec<HistoryEntry>| v.into_iter().map(|e| e.command).collect::<Vec<_>>();

        // Words in any order, every scope.
        let hits = all(BrowseQuery {
            text: "build cargo".into(),
            ..Default::default()
        });
        assert_eq!(hits.len(), 3);
        let failed = hits
            .iter()
            .find(|e| e.scope == "local" && e.command == "cargo build")
            .unwrap();
        assert_eq!(
            (failed.last_code, failed.last_duration_ms, failed.fail_count),
            (Some(101), Some(2500), 1)
        );

        // Unknown results (imported) are kept unless only successes are asked for.
        let ok = all(BrowseQuery {
            only_ok: true,
            scopes: vec!["local".into()],
            ..Default::default()
        });
        assert_eq!(cmds(ok), vec!["cargo build --release"]);
        let local = all(BrowseQuery {
            scopes: vec!["local".into()],
            ..Default::default()
        });
        assert!(local
            .iter()
            .any(|e| e.command == "make test" && e.last_code.is_none()));
        assert!(local.iter().all(|e| e.scope == "local"));

        let srv = all(BrowseQuery {
            cwd: "/srv".into(),
            ..Default::default()
        });
        assert_eq!((srv.len(), srv[0].scope.as_str()), (1, "ssh:host:1"));
        // LIKE wildcards are literal.
        assert!(all(BrowseQuery {
            text: "%".into(),
            ..Default::default()
        })
        .is_empty());
    }

    #[test]
    fn migrates_an_old_table() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(SCHEMA).unwrap();
        db.execute(
            "INSERT INTO history (scope, command, last_used) VALUES ('local', 'ls', 1)",
            [],
        )
        .unwrap();
        let s = HistoryStore::init(db).unwrap();
        s.record_result("local", "ls", "", 0, 5).unwrap();
        let e = &s.browse(&BrowseQuery::default()).unwrap()[0];
        assert_eq!((e.last_code, e.ok_count, e.count), (Some(0), 1, 1));
    }
}

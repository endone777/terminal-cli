//! Commands behind the suggestion engine: history, snippets, paths, cwd.

use std::sync::Arc;
use std::time::Duration;

use tauri::State;

use crate::complete::{self, PathEntry};
use crate::error::Result;
use crate::history::parse;
use crate::history::snippets::{Snippet, SnippetStore};
use crate::history::store::{BrowseQuery, HistoryEntry, HistoryItem, HistoryStore};
use crate::session::SessionManager;
use crate::ssh::client::{self, Connection};

pub(crate) fn ssh_conn(manager: &SessionManager, session_id: &str) -> Option<Arc<Connection>> {
    manager
        .with(session_id, |s| Ok(s.ssh_connection()))
        .ok()
        .flatten()
}

#[tauri::command]
pub fn history_record(
    store: State<'_, Arc<HistoryStore>>,
    scope: String,
    command: String,
    cwd: String,
) -> Result<()> {
    store.record(&scope, &command, &cwd)
}

#[tauri::command]
pub fn history_search(
    store: State<'_, Arc<HistoryStore>>,
    scope: String,
    prefix: String,
    cwd: String,
    limit: usize,
) -> Result<Vec<HistoryItem>> {
    store.search(&scope, &prefix, &cwd, limit.min(50))
}

/// How a command run ended (from shell integration), for the history browser.
#[tauri::command]
pub fn history_result(
    store: State<'_, Arc<HistoryStore>>,
    scope: String,
    command: String,
    cwd: String,
    code: i32,
    duration_ms: i64,
) -> Result<()> {
    store.record_result(&scope, &command, &cwd, code, duration_ms)
}

#[tauri::command]
pub fn history_browse(
    store: State<'_, Arc<HistoryStore>>,
    query: BrowseQuery,
) -> Result<Vec<HistoryEntry>> {
    store.browse(&query)
}

#[tauri::command]
pub fn history_delete(
    store: State<'_, Arc<HistoryStore>>,
    scope: String,
    command: String,
) -> Result<()> {
    store.delete(&scope, &command)
}

/// Seeds the local scope from ~/.bash_history and friends.
#[tauri::command]
pub fn history_import_local(store: State<'_, Arc<HistoryStore>>) -> Result<usize> {
    let mut total = 0;
    for f in parse::local_files() {
        if let Ok(text) = std::fs::read_to_string(&f) {
            total += store.import("local", &parse::parse(&text))?;
        }
    }
    Ok(total)
}

/// Seeds a server's scope from its shell history files.
#[tauri::command]
pub async fn history_import_remote(
    store: State<'_, Arc<HistoryStore>>,
    manager: State<'_, Arc<SessionManager>>,
    session_id: String,
    scope: String,
) -> Result<usize> {
    let Some(conn) = ssh_conn(&manager, &session_id) else {
        return Ok(0);
    };
    let text = client::exec(
        &conn,
        parse::REMOTE_COMMAND,
        Duration::from_secs(10),
        2 << 20,
    )
    .await?;
    store.import(&scope, &parse::parse(&text))
}

/// Completes a path prefix in `cwd`: on the SSH server for SSH sessions, else locally.
#[tauri::command]
pub async fn complete_path(
    manager: State<'_, Arc<SessionManager>>,
    session_id: Option<String>,
    cwd: String,
    prefix: String,
) -> Result<Vec<PathEntry>> {
    if let Some(conn) = session_id.as_deref().and_then(|id| ssh_conn(&manager, id)) {
        let out = client::exec(
            &conn,
            &complete::remote_command(&cwd, &prefix),
            Duration::from_secs(4),
            256 << 10,
        )
        .await?;
        return Ok(complete::parse_ls(&out, &prefix));
    }
    Ok(
        tokio::task::spawn_blocking(move || complete::local(&cwd, &prefix))
            .await
            .unwrap_or_default(),
    )
}

#[tauri::command]
pub fn session_cwd(manager: State<'_, Arc<SessionManager>>, id: String) -> Option<String> {
    manager.with(&id, |s| Ok(s.cwd())).ok().flatten()
}

#[tauri::command]
pub fn snippets_list(store: State<'_, Arc<SnippetStore>>) -> Result<Vec<Snippet>> {
    store.list()
}

#[tauri::command]
pub fn snippets_save(store: State<'_, Arc<SnippetStore>>, snippet: Snippet) -> Result<Snippet> {
    store.save(snippet)
}

#[tauri::command]
pub fn snippets_delete(store: State<'_, Arc<SnippetStore>>, id: String) -> Result<()> {
    store.delete(&id)
}

#[tauri::command]
pub fn snippets_mark_used(store: State<'_, Arc<SnippetStore>>, id: String) -> Result<()> {
    store.mark_used(&id)
}

/// The line that loads shell integration into an SSH session's shell, or
/// `None` when the server's login shell has no hooks or lacks `base64`.
#[tauri::command]
pub async fn ssh_integration_bootstrap(
    manager: State<'_, Arc<SessionManager>>,
    session_id: String,
) -> Result<Option<String>> {
    let Some(conn) = ssh_conn(&manager, &session_id) else {
        return Ok(None);
    };
    let out = client::exec(
        &conn,
        r#"printf '%s\n' "$SHELL"; command -v base64 >/dev/null 2>&1 && echo base64"#,
        Duration::from_secs(6),
        4096,
    )
    .await?;
    let mut lines = out.lines();
    let shell = lines.next().unwrap_or_default();
    if !lines.any(|l| l.trim() == "base64") {
        return Ok(None);
    }
    Ok(crate::session::integration::remote_bootstrap(shell))
}

/// Program names in the directories of `path` (a shell's PATH, reported by
/// shell integration): on the SSH server for SSH sessions, else locally.
#[tauri::command]
pub async fn list_executables(
    manager: State<'_, Arc<SessionManager>>,
    session_id: Option<String>,
    path: String,
) -> Result<Vec<String>> {
    if let Some(conn) = session_id.as_deref().and_then(|id| ssh_conn(&manager, id)) {
        if path.split(':').all(|d| !d.starts_with('/')) {
            return Ok(Vec::new());
        }
        let out = client::exec(
            &conn,
            &complete::remote_executables_command(&path),
            Duration::from_secs(15),
            4 << 20,
        )
        .await?;
        let mut names: Vec<String> = out
            .lines()
            .map(str::to_string)
            .filter(|l| !l.is_empty())
            .collect();
        names.sort();
        names.dedup();
        return Ok(names);
    }
    Ok(
        tokio::task::spawn_blocking(move || complete::local_executables(&path))
            .await
            .unwrap_or_default(),
    )
}

/// Runs a command that lists choices for a snippet argument (git branches,
/// docker containers…) where the pane is: on its SSH server or locally, in
/// its folder. Returns the distinct non-empty lines.
#[tauri::command]
pub async fn capture_choices(
    manager: State<'_, Arc<SessionManager>>,
    session_id: Option<String>,
    cwd: String,
    command: String,
) -> Result<Vec<String>> {
    const TIMEOUT: Duration = Duration::from_secs(6);
    let out = if let Some(conn) = session_id.as_deref().and_then(|id| ssh_conn(&manager, id)) {
        let cd = if cwd.is_empty() {
            String::new()
        } else {
            format!("cd {} 2>/dev/null; ", complete::sh_quote(&cwd))
        };
        client::exec(&conn, &format!("{cd}{command}"), TIMEOUT, 256 << 10).await?
    } else {
        local_capture(&cwd, &command, TIMEOUT).await?
    };
    Ok(choice_lines(&out))
}

/// Distinct non-empty lines, in order, at most 500.
fn choice_lines(out: &str) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    out.lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && seen.insert(l.to_string()))
        .take(500)
        .map(String::from)
        .collect()
}

async fn local_capture(cwd: &str, command: &str, timeout: Duration) -> Result<String> {
    let mut cmd = if cfg!(windows) && which("sh").is_none() {
        let mut c = tokio::process::Command::new("powershell");
        c.args(["-NoProfile", "-Command", command]);
        c
    } else {
        let mut c = tokio::process::Command::new("sh");
        c.args(["-c", command]);
        c
    };
    if !cwd.is_empty() && std::path::Path::new(cwd).is_dir() {
        cmd.current_dir(cwd);
    }
    cmd.stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true);
    let out = tokio::time::timeout(timeout, cmd.output())
        .await
        .map_err(|_| crate::error::Error::Other("command timed out".into()))?
        .map_err(crate::error::other)?;
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

fn which(name: &str) -> Option<std::path::PathBuf> {
    std::env::split_paths(&std::env::var_os("PATH")?)
        .map(|d| d.join(name))
        .find(|p| p.is_file())
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[tokio::test]
    async fn captures_choices_in_the_pane_folder() {
        let dir = std::env::temp_dir();
        let out = local_capture(
            &dir.to_string_lossy(),
            "pwd; printf 'b\\n\\n a \\nb\\n'",
            Duration::from_secs(5),
        )
        .await
        .unwrap();
        let lines = choice_lines(&out);
        let pwd = std::fs::canonicalize(&dir).unwrap();
        assert_eq!(
            lines,
            vec![pwd.to_string_lossy().into_owned(), "b".into(), "a".into()]
        );
        assert!(local_capture("", "sleep 3", Duration::from_millis(200))
            .await
            .is_err());
    }
}

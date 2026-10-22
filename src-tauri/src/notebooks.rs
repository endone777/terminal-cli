//! Notebooks: Markdown files with runnable command blocks (runbooks), kept as
//! plain `.md` files in the config folder so any editor or git can use them.

use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::Serialize;

use crate::error::{other, Error, Result};

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NotebookInfo {
    /// The file name without `.md`.
    pub id: String,
    /// The first `# heading`, else the id.
    pub title: String,
    /// Seconds since the epoch.
    pub modified: i64,
}

const EXAMPLE: &str = r#"# Server health check

A runbook: every code block has **Insert** and **Run** buttons that send it
to the active tab — local or SSH. `{{name}}` asks for a value first.

## Load and memory

```bash
uptime
free -h
```

## Disks

```bash
df -h -x tmpfs -x devtmpfs
```

## Biggest folders here

```bash
du -xh --max-depth=1 . 2>/dev/null | sort -h | tail -n 10
```

## Logs of a service

```bash
journalctl -u {{service}} -n 100 --no-pager
```
"#;

pub struct Notebooks {
    dir: PathBuf,
}

impl Notebooks {
    pub fn new(dir: PathBuf) -> Self {
        Self { dir }
    }

    pub fn default_dir() -> PathBuf {
        crate::config::config_dir().join("notebooks")
    }

    fn path(&self, id: &str) -> Result<PathBuf> {
        let bad = id.is_empty()
            || id.len() > 120
            || id.starts_with('.')
            || id
                .chars()
                .any(|c| matches!(c, '/' | '\\' | ':' | '\0') || c.is_control());
        if bad {
            return Err(Error::coded("notebooks.bad_name", "invalid notebook name"));
        }
        Ok(self.dir.join(format!("{id}.md")))
    }

    /// All notebooks, newest first. The first call creates the folder with an example.
    pub fn list(&self) -> Result<Vec<NotebookInfo>> {
        if !self.dir.exists() {
            std::fs::create_dir_all(&self.dir).map_err(other)?;
            std::fs::write(self.dir.join("server-health.md"), EXAMPLE).map_err(other)?;
        }
        let mut out = Vec::new();
        for e in std::fs::read_dir(&self.dir).map_err(other)?.flatten() {
            let p = e.path();
            if p.extension().and_then(|x| x.to_str()) != Some("md") {
                continue;
            }
            let Some(id) = p.file_stem().map(|s| s.to_string_lossy().into_owned()) else {
                continue;
            };
            let text = std::fs::read_to_string(&p).unwrap_or_default();
            out.push(NotebookInfo {
                title: title_of(&text).unwrap_or_else(|| id.clone()),
                id,
                modified: modified(&p),
            });
        }
        out.sort_by(|a, b| b.modified.cmp(&a.modified).then(a.title.cmp(&b.title)));
        Ok(out)
    }

    pub fn load(&self, id: &str) -> Result<String> {
        std::fs::read_to_string(self.path(id)?).map_err(other)
    }

    /// Saves a notebook; a new one (no id) gets a file name from its title.
    pub fn save(&self, id: Option<&str>, content: &str) -> Result<String> {
        std::fs::create_dir_all(&self.dir).map_err(other)?;
        let id = match id {
            Some(id) => id.to_string(),
            None => self.free_name(&slug(&title_of(content).unwrap_or_default())),
        };
        let path = self.path(&id)?;
        let tmp = path.with_extension("md.tmp");
        std::fs::write(&tmp, content).map_err(other)?;
        std::fs::rename(&tmp, &path).map_err(other)?;
        Ok(id)
    }

    pub fn delete(&self, id: &str) -> Result<()> {
        std::fs::remove_file(self.path(id)?).map_err(other)
    }

    fn free_name(&self, base: &str) -> String {
        let base = if base.is_empty() { "notebook" } else { base };
        let mut name = base.to_string();
        let mut n = 2;
        while self.dir.join(format!("{name}.md")).exists() {
            name = format!("{base}-{n}");
            n += 1;
        }
        name
    }
}

fn title_of(text: &str) -> Option<String> {
    text.lines()
        .find_map(|l| l.strip_prefix("# "))
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty())
}

/// "Проверка сервера: диски!" → "проверка-сервера-диски" (letters of any script kept).
fn slug(title: &str) -> String {
    let mut out = String::new();
    for c in title.chars().flat_map(char::to_lowercase) {
        if c.is_alphanumeric() {
            out.push(c);
        } else if !out.ends_with('-') && !out.is_empty() {
            out.push('-');
        }
    }
    out.trim_end_matches('-').chars().take(60).collect()
}

fn modified(p: &Path) -> i64 {
    std::fs::metadata(p)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store() -> (Notebooks, PathBuf) {
        let dir = std::env::temp_dir().join(format!("orbit-nb-{}", uuid::Uuid::new_v4()));
        (Notebooks::new(dir.clone()), dir)
    }

    #[test]
    fn creates_example_then_saves_and_lists() {
        let (nb, dir) = store();
        let first = nb.list().unwrap();
        assert_eq!(first.len(), 1);
        assert_eq!(first[0].title, "Server health check");

        let id = nb
            .save(None, "# Деплой: шаги!\n\n```bash\nmake\n```\n")
            .unwrap();
        assert_eq!(id, "деплой-шаги");
        // The same title again gets a free name; saving by id overwrites.
        assert_eq!(nb.save(None, "# Деплой: шаги!\n").unwrap(), "деплой-шаги-2");
        nb.save(Some(&id), "# Деплой\nnew").unwrap();
        assert_eq!(nb.load(&id).unwrap(), "# Деплой\nnew");
        let titles: Vec<_> = nb.list().unwrap().into_iter().map(|n| n.title).collect();
        assert!(titles.contains(&"Деплой".to_string()));

        nb.delete("деплой-шаги-2").unwrap();
        assert_eq!(nb.list().unwrap().len(), 2);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn rejects_paths_outside_the_folder() {
        let (nb, _) = store();
        for id in ["../x", "a/b", "a\\b", ".hidden", ""] {
            assert!(nb.load(id).is_err(), "{id:?}");
            assert!(nb.save(Some(id), "x").is_err(), "{id:?}");
        }
        assert_eq!(slug("  Hello,  World — 2  "), "hello-world-2");
        assert_eq!(nb.free_name(""), "notebook");
    }

    #[test]
    fn untitled_notes_and_an_emptied_folder() {
        let (nb, dir) = store();
        let example = nb.list().unwrap().remove(0).id;
        let id = nb.save(None, "just text, no heading").unwrap();
        assert_eq!(id, "notebook");
        let listed = nb.list().unwrap();
        assert!(listed
            .iter()
            .any(|n| n.id == "notebook" && n.title == "notebook"));
        // Deleting everything does not bring the example back.
        nb.delete(&id).unwrap();
        nb.delete(&example).unwrap();
        assert!(nb.list().unwrap().is_empty());
        assert!(nb.delete("missing").is_err());
        let _ = std::fs::remove_dir_all(dir);
    }
}

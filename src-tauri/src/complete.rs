//! Path completion for the suggestion engine, locally or on an SSH server.

use std::path::{Path, PathBuf};

use serde::Serialize;

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PathEntry {
    pub name: String,
    pub dir: bool,
}

const LIMIT: usize = 200;

/// "src/li" → ("src/", "li"); "li" → ("", "li"); "~/" → ("~/", "").
pub fn split(prefix: &str) -> (&str, &str) {
    match prefix.rfind('/') {
        Some(i) => (&prefix[..=i], &prefix[i + 1..]),
        None => ("", prefix),
    }
}

fn expand(dir: &str, cwd: &Path) -> PathBuf {
    if let Some(rest) = dir
        .strip_prefix("~/")
        .or(if dir == "~" { Some("") } else { None })
    {
        if let Some(home) = dirs::home_dir() {
            return home.join(rest);
        }
    }
    let p = Path::new(dir);
    if p.is_absolute() {
        p.to_path_buf()
    } else {
        cwd.join(p)
    }
}

fn finish(mut v: Vec<PathEntry>) -> Vec<PathEntry> {
    v.sort_by(|a, b| {
        b.dir
            .cmp(&a.dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    v.truncate(LIMIT);
    v
}

fn wanted(name: &str, base: &str) -> bool {
    // Hidden files only when the user started typing a dot.
    (base.starts_with('.') || !name.starts_with('.'))
        && if cfg!(windows) {
            name.to_lowercase().starts_with(&base.to_lowercase())
        } else {
            name.starts_with(base)
        }
}

pub fn local(cwd: &str, prefix: &str) -> Vec<PathEntry> {
    let (dir, base) = split(prefix);
    let cwd = if cwd.is_empty() {
        dirs::home_dir().unwrap_or_else(|| PathBuf::from("."))
    } else {
        PathBuf::from(cwd)
    };
    let Ok(entries) = std::fs::read_dir(expand(dir, &cwd)) else {
        return Vec::new();
    };
    finish(
        entries
            .flatten()
            .filter_map(|e| {
                let name = e.file_name().to_string_lossy().into_owned();
                wanted(&name, base).then(|| PathEntry {
                    dir: e.path().is_dir(),
                    name,
                })
            })
            .collect(),
    )
}

/// POSIX single-quote escaping; a leading "~/" stays unquoted so the shell expands it.
pub fn sh_quote(s: &str) -> String {
    let (home, rest) = match s.strip_prefix("~/") {
        Some(r) => ("~/", r),
        None if s == "~" => ("~", ""),
        None => ("", s),
    };
    if rest.is_empty() {
        return if home.is_empty() {
            "''".into()
        } else {
            home.into()
        };
    }
    format!("{home}'{}'", rest.replace('\'', r"'\''"))
}

/// The command listing a directory on the server; entries ending in "/" are dirs.
pub fn remote_command(cwd: &str, prefix: &str) -> String {
    let (dir, _) = split(prefix);
    let target = if dir.is_empty() {
        ".".to_string()
    } else {
        sh_quote(dir)
    };
    let cd = if cwd.is_empty() {
        String::new()
    } else {
        format!("cd {} 2>/dev/null; ", sh_quote(cwd))
    };
    format!("{cd}LC_ALL=C ls -1Ap -- {target} 2>/dev/null | head -n 2000")
}

pub fn parse_ls(output: &str, prefix: &str) -> Vec<PathEntry> {
    let (_, base) = split(prefix);
    finish(
        output
            .lines()
            .filter(|l| !l.is_empty())
            .map(|l| match l.strip_suffix('/') {
                Some(n) => PathEntry {
                    name: n.to_string(),
                    dir: true,
                },
                None => PathEntry {
                    name: l.to_string(),
                    dir: false,
                },
            })
            .filter(|e| wanted(&e.name, base))
            .collect(),
    )
}

/// Program names in the directories of a shell's PATH (`:`-separated). Only
/// directory entries are read; executability is checked except on Windows
/// drives mounted in WSL (/mnt/*), where every file looks executable anyway
/// and a stat per file takes seconds.
pub fn local_executables(path: &str) -> Vec<String> {
    let mut names = Vec::new();
    for dir in path.split(':').filter(|d| !d.is_empty()) {
        let Ok(rd) = std::fs::read_dir(dir) else {
            continue;
        };
        let check = !dir.starts_with("/mnt/");
        for e in rd.flatten() {
            if e.file_type().map(|t| t.is_dir()).unwrap_or(true) {
                continue;
            }
            if check && !is_executable(&e.path()) {
                continue;
            }
            names.push(e.file_name().to_string_lossy().into_owned());
        }
    }
    names.sort();
    names.dedup();
    names
}

#[cfg(unix)]
fn is_executable(p: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(p)
        .map(|m| m.permissions().mode() & 0o111 != 0)
        .unwrap_or(false)
}

#[cfg(not(unix))]
fn is_executable(_: &Path) -> bool {
    true
}

/// Lists the files of every PATH directory on a server, one name per line.
pub fn remote_executables_command(path: &str) -> String {
    let dirs: Vec<String> = path
        .split(':')
        .filter(|d| d.starts_with('/'))
        .map(sh_quote)
        .collect();
    format!(
        "for d in {}; do ls -1 \"$d\" 2>/dev/null; done",
        dirs.join(" ")
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_and_quotes() {
        assert_eq!(split("src/li"), ("src/", "li"));
        assert_eq!(split("li"), ("", "li"));
        assert_eq!(sh_quote("~/my dir/"), "~/'my dir/'");
        assert_eq!(sh_quote("it's"), r"'it'\''s'");
        assert!(remote_command("/var/log", "ng").contains("cd '/var/log'"));
    }

    #[test]
    fn local_listing() {
        let dir = std::env::temp_dir().join(format!("orbit-cmp-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join("src")).unwrap();
        std::fs::write(dir.join("setup.sh"), "").unwrap();
        std::fs::write(dir.join(".secret"), "").unwrap();
        let cwd = dir.to_string_lossy();
        let hits = local(&cwd, "s");
        assert_eq!(
            hits,
            [
                PathEntry {
                    name: "src".into(),
                    dir: true
                },
                PathEntry {
                    name: "setup.sh".into(),
                    dir: false
                }
            ]
        );
        assert!(local(&cwd, "").iter().all(|e| e.name != ".secret"));
        assert_eq!(local(&cwd, ".")[0].name, ".secret");
    }

    #[test]
    fn parses_ls() {
        let out = "bin/\nnotes.txt\n.cache/\n";
        assert_eq!(
            parse_ls(out, "n"),
            [PathEntry {
                name: "notes.txt".into(),
                dir: false
            }]
        );
        assert_eq!(
            parse_ls(out, "")[0],
            PathEntry {
                name: "bin".into(),
                dir: true
            }
        );
    }

    #[cfg(unix)]
    #[test]
    fn lists_programs_of_path() {
        use std::os::unix::fs::PermissionsExt;
        let a = std::env::temp_dir().join(format!("orbit-exe-a-{}", std::process::id()));
        let b = a.with_extension("b");
        for d in [&a, &b] {
            std::fs::create_dir_all(d.join("subdir")).unwrap();
        }
        let mk = |p: PathBuf, mode: u32| {
            std::fs::write(&p, "").unwrap();
            std::fs::set_permissions(&p, std::fs::Permissions::from_mode(mode)).unwrap();
        };
        mk(a.join("tool"), 0o755);
        mk(a.join("notes.txt"), 0o644);
        mk(b.join("tool"), 0o755);
        mk(b.join("other"), 0o700);
        let path = format!("{}::{}:/does/not/exist", a.display(), b.display());
        assert_eq!(local_executables(&path), vec!["other", "tool"]);
        let _ = std::fs::remove_dir_all(&a);
        let _ = std::fs::remove_dir_all(&b);
    }

    #[test]
    fn remote_program_listing_quotes_dirs() {
        assert_eq!(
            remote_executables_command("/usr/bin:relative:/opt/it's"),
            r#"for d in '/usr/bin' '/opt/it'\''s'; do ls -1 "$d" 2>/dev/null; done"#
        );
    }
}

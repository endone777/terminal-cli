//! Minimal `~/.ssh/config` reader: concrete `Host` aliases with HostName, User,
//! Port, IdentityFile and ProxyJump. Wildcard blocks supply defaults.

use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Default, PartialEq)]
pub struct SshConfigHost {
    pub alias: String,
    pub host_name: Option<String>,
    pub user: Option<String>,
    pub port: Option<u16>,
    pub identity_file: Option<String>,
    pub proxy_jump: Option<String>,
    /// From a `# folder: Work/Client A` comment above the Host block.
    pub folder: Option<String>,
}

#[derive(Default)]
struct Block {
    patterns: Vec<String>,
    opts: SshConfigHost,
    folder: Option<String>,
}

/// `# folder: Work/A`, `# group = Lab`, `# папка: Работа` → the folder ("" ends one).
fn folder_comment(line: &str) -> Option<String> {
    let body = line.strip_prefix('#')?.trim();
    let (key, value) = body.split_once([':', '='])?;
    let key = key.trim().to_lowercase();
    ["folder", "group", "папка", "orbit folder"]
        .contains(&key.as_str())
        .then(|| value.trim().to_string())
}

fn is_wildcard(p: &str) -> bool {
    p.contains(['*', '?']) || p.starts_with('!')
}

/// Glob match supporting `*` and `?`.
fn glob(pattern: &str, text: &str) -> bool {
    fn rec(p: &[char], t: &[char]) -> bool {
        match (p.first(), t.first()) {
            (None, None) => true,
            (Some('*'), _) => rec(&p[1..], t) || (!t.is_empty() && rec(p, &t[1..])),
            (Some('?'), Some(_)) => rec(&p[1..], &t[1..]),
            (Some(a), Some(b)) if a.eq_ignore_ascii_case(b) => rec(&p[1..], &t[1..]),
            _ => false,
        }
    }
    let p: Vec<char> = pattern.chars().collect();
    let t: Vec<char> = text.chars().collect();
    rec(&p, &t)
}

fn matches(patterns: &[String], alias: &str) -> bool {
    let mut hit = false;
    for p in patterns {
        if let Some(neg) = p.strip_prefix('!') {
            if glob(neg, alias) {
                return false;
            }
        } else if glob(p, alias) {
            hit = true;
        }
    }
    hit
}

fn set_once<T>(slot: &mut Option<T>, v: T) {
    // First value wins, like OpenSSH.
    if slot.is_none() {
        *slot = Some(v);
    }
}

pub fn parse(text: &str) -> Vec<SshConfigHost> {
    let mut blocks: Vec<Block> = vec![Block {
        patterns: vec!["*".into()],
        ..Default::default()
    }];
    let mut skipping = false;
    let mut folder: Option<String> = None;

    for raw in text.lines() {
        let line = raw.trim();
        if let Some(f) = folder_comment(line) {
            folder = (!f.is_empty()).then_some(f);
            continue;
        }
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let (key, value) = match line.split_once(|c: char| c.is_whitespace() || c == '=') {
            Some((k, v)) => (
                k.to_ascii_lowercase(),
                v.trim_start_matches(|c: char| c.is_whitespace() || c == '=')
                    .trim(),
            ),
            None => continue,
        };
        let value = value.trim_matches('"');
        match key.as_str() {
            "host" => {
                skipping = false;
                blocks.push(Block {
                    patterns: value.split_whitespace().map(String::from).collect(),
                    folder: folder.clone(),
                    ..Default::default()
                });
                continue;
            }
            // Match blocks have conditions we do not evaluate.
            "match" => {
                skipping = true;
                continue;
            }
            _ => {}
        }
        if skipping {
            continue;
        }
        let o = &mut blocks.last_mut().unwrap().opts;
        match key.as_str() {
            "hostname" => set_once(&mut o.host_name, value.to_string()),
            "user" => set_once(&mut o.user, value.to_string()),
            "port" => {
                if let Ok(p) = value.parse() {
                    set_once(&mut o.port, p)
                }
            }
            "identityfile" => set_once(&mut o.identity_file, value.to_string()),
            "proxyjump" if !value.eq_ignore_ascii_case("none") => {
                set_once(&mut o.proxy_jump, value.to_string())
            }
            _ => {}
        }
    }

    let aliases: Vec<String> = blocks
        .iter()
        .flat_map(|b| b.patterns.iter())
        .filter(|p| !is_wildcard(p))
        .cloned()
        .collect();

    let mut out: Vec<SshConfigHost> = Vec::new();
    for alias in aliases {
        if out.iter().any(|h| h.alias == alias) {
            continue;
        }
        let mut h = SshConfigHost {
            alias: alias.clone(),
            ..Default::default()
        };
        // The folder of the block that names the alias itself.
        h.folder = blocks
            .iter()
            .find(|b| b.patterns.iter().any(|p| p == &alias))
            .and_then(|b| b.folder.clone());
        // Apply blocks in file order; the leading implicit "*" block holds top-level options.
        for b in blocks.iter().filter(|b| matches(&b.patterns, &alias)) {
            let o = &b.opts;
            if let Some(v) = &o.host_name {
                set_once(&mut h.host_name, v.clone())
            }
            if let Some(v) = &o.user {
                set_once(&mut h.user, v.clone())
            }
            if let Some(v) = o.port {
                set_once(&mut h.port, v)
            }
            if let Some(v) = &o.identity_file {
                set_once(&mut h.identity_file, v.clone())
            }
            if let Some(v) = &o.proxy_jump {
                set_once(&mut h.proxy_jump, v.clone())
            }
        }
        out.push(h);
    }
    out
}

pub fn default_path() -> Option<PathBuf> {
    dirs::home_dir().map(|h| h.join(".ssh").join("config"))
}

pub fn load(path: &Path) -> Vec<SshConfigHost> {
    std::fs::read_to_string(path)
        .map(|t| parse(&t))
        .unwrap_or_default()
}

/// Parses `[user@]host[:port]`; used for ProxyJump values and Quick Connect.
pub fn parse_destination(s: &str) -> Option<(Option<String>, String, Option<u16>)> {
    let s = s.trim().trim_start_matches("ssh://");
    if s.is_empty() || s.contains(char::is_whitespace) {
        return None;
    }
    let (user, rest) = match s.rsplit_once('@') {
        Some((u, r)) if !u.is_empty() => (Some(u.to_string()), r),
        Some(_) => return None,
        None => (None, s),
    };
    // [ipv6]:port
    if let Some(inner) = rest.strip_prefix('[') {
        let (host, after) = inner.split_once(']')?;
        let port = match after.strip_prefix(':') {
            Some(p) => Some(p.parse().ok()?),
            None if after.is_empty() => None,
            None => return None,
        };
        return Some((user, host.to_string(), port));
    }
    match rest.rsplit_once(':') {
        Some((h, p)) if !h.contains(':') => Some((user, h.to_string(), Some(p.parse().ok()?))),
        _ => Some((user, rest.to_string(), None)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = r#"
# comment
User globaluser

Host web prod-web
    HostName 10.0.0.5
    Port 2222
    IdentityFile ~/.ssh/web_ed25519

Host db
    HostName=db.internal
    User postgres
    ProxyJump bastion

Host bastion
    HostName bastion.example.com
    User jump

Host *.example.com
    User wild

Host *
    Port 22
    IdentityFile ~/.ssh/id_default

Match host foo
    User ignored
"#;

    #[test]
    fn parses_hosts_with_defaults() {
        let hosts = parse(SAMPLE);
        let names: Vec<_> = hosts.iter().map(|h| h.alias.as_str()).collect();
        assert_eq!(names, ["web", "prod-web", "db", "bastion"]);

        let web = &hosts[0];
        assert_eq!(web.host_name.as_deref(), Some("10.0.0.5"));
        assert_eq!(web.port, Some(2222));
        assert_eq!(web.user.as_deref(), Some("globaluser"));
        assert_eq!(web.identity_file.as_deref(), Some("~/.ssh/web_ed25519"));

        let db = &hosts[2];
        assert_eq!(db.host_name.as_deref(), Some("db.internal"));
        assert_eq!(
            db.user.as_deref(),
            Some("globaluser"),
            "top-level User comes first"
        );
        assert_eq!(db.proxy_jump.as_deref(), Some("bastion"));
        assert_eq!(db.port, Some(22));
        assert_eq!(db.identity_file.as_deref(), Some("~/.ssh/id_default"));
    }

    #[test]
    fn destinations() {
        assert_eq!(
            parse_destination("root@1.2.3.4:2200"),
            Some((Some("root".into()), "1.2.3.4".into(), Some(2200)))
        );
        assert_eq!(parse_destination("host"), Some((None, "host".into(), None)));
        assert_eq!(
            parse_destination("u@[::1]:22"),
            Some((Some("u".into()), "::1".into(), Some(22)))
        );
        assert_eq!(
            parse_destination("fe80::1"),
            Some((None, "fe80::1".into(), None))
        );
        assert_eq!(parse_destination("a b"), None);
        assert_eq!(parse_destination("@host"), None);
        assert_eq!(parse_destination("host:abc"), None);
    }

    #[test]
    fn glob_works() {
        assert!(glob("*.example.com", "a.example.com"));
        assert!(!glob("*.example.com", "example.com"));
        assert!(glob("web-?", "web-1"));
    }
}

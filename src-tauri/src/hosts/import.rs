//! Importing `~/.ssh/config` into the host store, and resolving Quick Connect input.

use super::store::{current_user, Host, HostStore};
use crate::error::{Error, Result};
use crate::ssh::auth::{AuthMethod, Credentials};
use crate::ssh::client::Target;
use crate::ssh::config::{parse_destination, SshConfigHost};

const IMPORT_GROUP: &str = "SSH config";

fn new_host(
    name: &str,
    host: &str,
    port: Option<u16>,
    user: Option<&str>,
    key: Option<&str>,
) -> Host {
    Host {
        id: String::new(),
        name: name.to_string(),
        group: IMPORT_GROUP.into(),
        host: host.to_string(),
        port: port.unwrap_or(22),
        user: user.unwrap_or_default().to_string(),
        auth: AuthMethod::Auto,
        key_path: key.map(String::from),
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

/// Finds a saved host by name, or creates one for a `[user@]host[:port]` hop.
fn ensure_hop(store: &HostStore, hop: &str) -> Result<String> {
    if let Some(h) = store.list()?.into_iter().find(|h| h.name == hop) {
        return Ok(h.id);
    }
    let (user, host, port) = parse_destination(hop)
        .ok_or_else(|| Error::Other(format!("bad ProxyJump value: {hop}")))?;
    Ok(store
        .save(new_host(hop, &host, port, user.as_deref(), None))?
        .id)
}

/// Adds hosts that are not saved yet (matched by name). Returns how many were added.
pub fn import(store: &HostStore, entries: &[SshConfigHost]) -> Result<usize> {
    let existing: Vec<String> = store.list()?.into_iter().map(|h| h.name).collect();
    let folders = import_folders(entries);
    let mut added = Vec::new();
    for e in entries.iter().filter(|e| !existing.contains(&e.alias)) {
        let mut h = new_host(
            &e.alias,
            e.host_name.as_deref().unwrap_or(&e.alias),
            e.port,
            e.user.as_deref(),
            e.identity_file.as_deref(),
        );
        h.group = folders[&e.alias].clone();
        added.push((store.save(h)?, e));
    }
    // Second pass: link ProxyJump now that every alias exists. "a,b" means a, then b.
    for (host, entry) in &added {
        let Some(pj) = &entry.proxy_jump else {
            continue;
        };
        let hops: Vec<&str> = pj
            .split(',')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .collect();
        let mut prev: Option<String> = None;
        for hop in &hops {
            let id = ensure_hop(store, hop)?;
            if let Some(p) = &prev {
                let mut h = store.get(&id)?;
                if h.jump_host_id.is_none() && h.id != *p {
                    h.jump_host_id = Some(p.clone());
                    let _ = store.save(h);
                }
            }
            prev = Some(id);
        }
        if let Some(last) = prev {
            let mut h = store.get(&host.id)?;
            h.jump_host_id = Some(last);
            if let Err(e) = store.save(h) {
                log::warn!("ProxyJump for {}: {e}", host.name);
            }
        }
    }
    Ok(added.len())
}

/// The folder of every imported alias: the `# folder:` comment if the file has
/// any; otherwise "SSH config/<prefix>" for aliases sharing a prefix before
/// `-`, `_` or `.` (two or more of them), else "SSH config".
fn import_folders(entries: &[SshConfigHost]) -> std::collections::HashMap<String, String> {
    let commented = entries.iter().any(|e| e.folder.is_some());
    let prefix = |alias: &str| {
        alias
            .split(['-', '_', '.'])
            .next()
            .filter(|p| p.len() < alias.len())
            .map(str::to_string)
    };
    let mut counts = std::collections::HashMap::<String, usize>::new();
    for e in entries {
        if let Some(p) = prefix(&e.alias) {
            *counts.entry(p).or_default() += 1;
        }
    }
    entries
        .iter()
        .map(|e| {
            let folder = if commented {
                e.folder.clone().unwrap_or_else(|| IMPORT_GROUP.into())
            } else {
                match prefix(&e.alias) {
                    Some(p) if counts[&p] >= 2 => format!("{IMPORT_GROUP}/{p}"),
                    _ => IMPORT_GROUP.into(),
                }
            };
            (e.alias.clone(), folder)
        })
        .collect()
}

/// Resolves Quick Connect input: an ssh-config alias or `[user@]host[:port]`.
pub fn quick_target(input: &str, entries: &[SshConfigHost]) -> Result<Target> {
    let (user, host, port) = parse_destination(input).ok_or_else(|| {
        Error::coded_arg(
            "ssh.bad_destination",
            input,
            format!("not a valid destination: {input}"),
        )
    })?;
    let cfg = entries.iter().find(|e| e.alias == host);
    let mut t = Target {
        host: cfg.and_then(|c| c.host_name.clone()).unwrap_or(host),
        port: port.or(cfg.and_then(|c| c.port)).unwrap_or(22),
        user: user
            .or(cfg.and_then(|c| c.user.clone()))
            .unwrap_or_else(current_user),
        creds: Credentials {
            key_path: cfg.and_then(|c| c.identity_file.as_ref().map(Into::into)),
            ..Default::default()
        },
        jumps: Vec::new(),
        known_hosts: None,
    };
    if let Some(pj) = cfg.and_then(|c| c.proxy_jump.as_deref()) {
        for hop in pj.split(',').map(str::trim).filter(|s| !s.is_empty()) {
            // Hops resolve through the config too, but without nesting their own jumps.
            let mut j = quick_target(hop, &[])?;
            if let Some(hc) = entries.iter().find(|e| e.alias == hop) {
                j.host = hc.host_name.clone().unwrap_or(j.host);
                j.port = hc.port.unwrap_or(j.port);
                if let Some(u) = &hc.user {
                    j.user = u.clone();
                }
                j.creds.key_path = hc.identity_file.as_ref().map(Into::into);
            }
            t.jumps.push(j);
        }
    }
    Ok(t)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ssh::config::parse;

    const CFG: &str = "
Host bastion
  HostName bastion.example.com
  User jump
Host db
  HostName db.internal
  User pg
  Port 5022
  ProxyJump bastion
Host deep
  HostName deep.internal
  ProxyJump bastion,ops@mid:2200
";

    #[test]
    fn imports_with_proxy_jump() {
        let store = HostStore::in_memory().unwrap();
        let n = import(&store, &parse(CFG)).unwrap();
        assert_eq!(n, 3);
        let hosts = store.list().unwrap();
        let by = |name: &str| hosts.iter().find(|h| h.name == name).unwrap().clone();
        assert_eq!(by("db").jump_host_id, Some(by("bastion").id));
        assert_eq!(by("db").port, 5022);
        // "ops@mid:2200" became its own host, chained behind bastion.
        let mid = by("ops@mid:2200");
        assert_eq!(mid.host, "mid");
        assert_eq!(mid.user, "ops");
        assert_eq!(mid.jump_host_id, Some(by("bastion").id));
        assert_eq!(by("deep").jump_host_id, Some(mid.id));
        // Re-import adds nothing.
        assert_eq!(import(&store, &parse(CFG)).unwrap(), 0);
    }

    #[test]
    fn quick_connect_uses_config() {
        let entries = parse(CFG);
        let t = quick_target("db", &entries).unwrap();
        assert_eq!(
            (t.host.as_str(), t.port, t.user.as_str()),
            ("db.internal", 5022, "pg")
        );
        assert_eq!(t.jumps.len(), 1);
        assert_eq!(t.jumps[0].host, "bastion.example.com");
        assert_eq!(t.jumps[0].user, "jump");

        let t = quick_target("root@10.1.1.1:2222", &entries).unwrap();
        assert_eq!(
            (t.host.as_str(), t.port, t.user.as_str()),
            ("10.1.1.1", 2222, "root")
        );
        assert!(quick_target("bad host", &entries).is_err());
    }

    #[test]
    fn folders_from_comments_or_prefixes() {
        let commented = "
# folder: Work/Client A
Host web db
  HostName 10.0.0.1
# folder:
Host plain
  HostName plain.example
";
        let store = HostStore::in_memory().unwrap();
        import(&store, &parse(commented)).unwrap();
        let group = |name: &str| {
            store
                .list()
                .unwrap()
                .into_iter()
                .find(|h| h.name == name)
                .unwrap()
                .group
        };
        assert_eq!(group("web"), "Work/Client A");
        assert_eq!(group("db"), "Work/Client A");
        assert_eq!(
            group("plain"),
            IMPORT_GROUP,
            "\"# folder:\" ends the folder"
        );

        let prefixed = "Host prod-web\nHost prod-db\nHost stage-web\nHost box\n";
        let store = HostStore::in_memory().unwrap();
        import(&store, &parse(prefixed)).unwrap();
        let group = |name: &str| {
            store
                .list()
                .unwrap()
                .into_iter()
                .find(|h| h.name == name)
                .unwrap()
                .group
        };
        assert_eq!(group("prod-web"), "SSH config/prod");
        assert_eq!(group("prod-db"), "SSH config/prod");
        assert_eq!(
            group("stage-web"),
            IMPORT_GROUP,
            "a prefix of one host is no folder"
        );
        assert_eq!(group("box"), IMPORT_GROUP);
    }
}

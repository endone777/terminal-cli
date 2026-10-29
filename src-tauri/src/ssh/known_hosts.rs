//! known_hosts, read the way OpenSSH reads it. russh's own reader gives up on
//! the whole file at the first line it cannot parse (a `@cert-authority`
//! marker, an unknown key type, tabs), which rejected every key; and it has
//! no way to replace a key that changed.

use std::borrow::Cow;
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use hmac::{Hmac, KeyInit, Mac};
use russh::keys::{parse_public_key_base64, PublicKey};
use sha1::Sha1;

#[derive(Debug, PartialEq, Eq)]
pub enum Check {
    Known,
    Unknown,
    /// A different key of the same type is recorded on this line (1-based).
    Changed {
        line: usize,
    },
}

/// ~/.ssh/known_hosts.
pub fn default_path() -> Option<PathBuf> {
    dirs::home_dir().map(|h| h.join(".ssh").join("known_hosts"))
}

fn host_port(host: &str, port: u16) -> Cow<'_, str> {
    if port == 22 {
        Cow::Borrowed(host)
    } else {
        Cow::Owned(format!("[{host}]:{port}"))
    }
}

/// One entry of a comma-separated host list: a name or a hashed `|1|salt|hash`.
fn matches_entry(host: &str, entry: &str) -> bool {
    let Some(hashed) = entry.strip_prefix("|1|") else {
        return entry == host;
    };
    let Some((salt, hash)) = hashed.split_once('|') else {
        return false;
    };
    let (Ok(salt), Ok(hash)) = (STANDARD.decode(salt), STANDARD.decode(hash)) else {
        return false;
    };
    let Ok(mac) = <Hmac<Sha1> as KeyInit>::new_from_slice(&salt) else {
        return false;
    };
    mac.chain_update(host.as_bytes())
        .verify_slice(&hash)
        .is_ok()
}

/// The key recorded on a line for `host`, if the line is a plain entry for it.
fn key_for(line: &str, host: &str) -> Option<PublicKey> {
    let line = line.trim();
    if line.is_empty() || line.starts_with('#') || line.starts_with('@') {
        return None;
    }
    let mut fields = line.split_whitespace();
    let (hosts, _algorithm, key) = (fields.next()?, fields.next()?, fields.next()?);
    if !hosts.split(',').any(|e| matches_entry(host, e)) {
        return None;
    }
    parse_public_key_base64(key).ok()
}

fn read(path: &Path) -> io::Result<String> {
    match fs::read_to_string(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(String::new()),
        r => r,
    }
}

pub fn check(path: &Path, host: &str, port: u16, key: &PublicKey) -> io::Result<Check> {
    let host = host_port(host, port);
    let mut changed = None;
    for (i, line) in read(path)?.lines().enumerate() {
        let Some(recorded) = key_for(line, &host) else {
            continue;
        };
        if recorded == *key {
            return Ok(Check::Known);
        }
        // Another key type for the same host is not a change (OpenSSH agrees).
        if recorded.algorithm() == key.algorithm() && changed.is_none() {
            changed = Some(i + 1);
        }
    }
    Ok(changed.map_or(Check::Unknown, |line| Check::Changed { line }))
}

/// Drops the host's keys of this type and records `key` instead. The file is
/// rewritten through a temporary file, so a failure leaves it as it was.
pub fn replace(path: &Path, host: &str, port: u16, key: &PublicKey) -> io::Result<()> {
    let name = host_port(host, port);
    let old = read(path)?;
    let mut out = String::with_capacity(old.len() + 128);
    for line in old.lines() {
        let stale = key_for(line, &name).is_some_and(|k| k.algorithm() == key.algorithm());
        if !stale {
            out.push_str(line);
            out.push('\n');
        }
    }
    let encoded = key
        .to_openssh()
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e.to_string()))?;
    out.push_str(&format!("{name} {encoded}\n"));

    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("orbit-tmp");
    {
        let mut f = fs::File::create(&tmp)?;
        f.write_all(out.as_bytes())?;
        f.sync_all()?;
    }
    // Keep the file's permissions (OpenSSH wants it private).
    if let Ok(meta) = fs::metadata(path) {
        fs::set_permissions(&tmp, meta.permissions())?;
    }
    fs::rename(&tmp, path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ssh::test_server::{key_from_seed, temp_dir};

    fn line(host: &str, key: &PublicKey) -> String {
        format!("{host} {}\n", key.to_openssh().unwrap())
    }

    #[test]
    fn skips_lines_it_cannot_read() {
        let dir = temp_dir();
        let kh = dir.join("known_hosts");
        let key = key_from_seed(1).public_key().clone();
        let text = format!(
            "# comment\n@cert-authority *.corp ssh-ed25519 AAAAnotakey\nbad line\nexample.com ssh-ed25519 !!!\n\n{}",
            line("example.com", &key).replace(' ', "\t")
        );
        fs::write(&kh, text).unwrap();
        assert_eq!(check(&kh, "example.com", 22, &key).unwrap(), Check::Known);
        assert_eq!(check(&kh, "other.com", 22, &key).unwrap(), Check::Unknown);
    }

    #[test]
    fn missing_file_is_unknown() {
        let kh = temp_dir().join("none");
        let key = key_from_seed(1).public_key().clone();
        assert_eq!(check(&kh, "h", 22, &key).unwrap(), Check::Unknown);
    }

    #[test]
    fn ports_and_host_lists() {
        let dir = temp_dir();
        let kh = dir.join("known_hosts");
        let key = key_from_seed(1).public_key().clone();
        fs::write(&kh, line("alias,[10.0.0.1]:2222", &key)).unwrap();
        assert_eq!(check(&kh, "10.0.0.1", 2222, &key).unwrap(), Check::Known);
        assert_eq!(check(&kh, "10.0.0.1", 22, &key).unwrap(), Check::Unknown);
        assert_eq!(check(&kh, "alias", 22, &key).unwrap(), Check::Known);
    }

    #[test]
    fn hashed_names() {
        let dir = temp_dir();
        let kh = dir.join("known_hosts");
        let key = key_from_seed(1).public_key().clone();
        let salt = [7u8; 20];
        let mac = <Hmac<Sha1> as KeyInit>::new_from_slice(&salt)
            .unwrap()
            .chain_update(b"secret.host")
            .finalize()
            .into_bytes();
        let entry = format!("|1|{}|{}", STANDARD.encode(salt), STANDARD.encode(mac));
        fs::write(&kh, line(&entry, &key)).unwrap();
        assert_eq!(check(&kh, "secret.host", 22, &key).unwrap(), Check::Known);
        assert_eq!(check(&kh, "other.host", 22, &key).unwrap(), Check::Unknown);
    }

    #[test]
    fn changed_key_is_replaced_and_others_kept() {
        let dir = temp_dir();
        let kh = dir.join("known_hosts");
        let old = key_from_seed(1).public_key().clone();
        let new = key_from_seed(2).public_key().clone();
        let neighbour = key_from_seed(3).public_key().clone();
        fs::write(
            &kh,
            format!("{}{}", line("neighbour", &neighbour), line("srv", &old)),
        )
        .unwrap();
        assert_eq!(
            check(&kh, "srv", 22, &new).unwrap(),
            Check::Changed { line: 2 }
        );

        replace(&kh, "srv", 22, &new).unwrap();
        assert_eq!(check(&kh, "srv", 22, &new).unwrap(), Check::Known);
        assert_eq!(
            check(&kh, "neighbour", 22, &neighbour).unwrap(),
            Check::Known
        );
        assert!(!fs::read_to_string(&kh)
            .unwrap()
            .contains(&old.to_openssh().unwrap()));
    }
}

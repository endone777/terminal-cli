//! Encrypted secret store protected by a master password.
//!
//! The key is derived with Argon2id; each entry is sealed with XChaCha20-Poly1305
//! using its name as associated data, so entries cannot be swapped between hosts.
//! The file holds no plaintext; the derived key lives only in memory while unlocked.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use argon2::{Algorithm, Argon2, Params, Version};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use chacha20poly1305::aead::rand_core::RngCore;
use chacha20poly1305::aead::{Aead, AeadCore, KeyInit, OsRng, Payload};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use crate::error::{other, Error, Result};

const VERIFIER: &[u8] = b"orbit-vault-v1";
const VERIFIER_AAD: &[u8] = b"verifier";

#[derive(Serialize, Deserialize, Clone)]
struct Sealed {
    nonce: String,
    ct: String,
}

#[derive(Serialize, Deserialize, Clone)]
struct Kdf {
    /// Memory in KiB, iterations, lanes.
    m: u32,
    t: u32,
    p: u32,
    salt: String,
}

#[derive(Serialize, Deserialize, Clone)]
struct VaultFile {
    version: u32,
    kdf: Kdf,
    verifier: Sealed,
    entries: BTreeMap<String, Sealed>,
}

type Key = Zeroizing<[u8; 32]>;

struct Inner {
    file: Option<VaultFile>,
    key: Option<Key>,
    last_used: Instant,
    auto_lock: Option<Duration>,
}

pub struct Vault {
    path: PathBuf,
    kdf_params: (u32, u32, u32),
    inner: Mutex<Inner>,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct VaultStatus {
    pub exists: bool,
    pub unlocked: bool,
}

fn locked() -> Error {
    Error::coded("vault.locked", "the password vault is locked")
}

fn missing() -> Error {
    Error::coded("vault.missing", "no master password has been set")
}

fn derive(password: &str, kdf: &Kdf) -> Result<Key> {
    let salt = B64.decode(&kdf.salt).map_err(other)?;
    let params = Params::new(kdf.m, kdf.t, kdf.p, Some(32)).map_err(other)?;
    let mut key: Key = Zeroizing::new([0u8; 32]);
    Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
        .hash_password_into(password.as_bytes(), &salt, key.as_mut())
        .map_err(other)?;
    Ok(key)
}

fn seal(key: &Key, aad: &[u8], plain: &[u8]) -> Result<Sealed> {
    let cipher = XChaCha20Poly1305::new(key.as_ref().into());
    let nonce = XChaCha20Poly1305::generate_nonce(&mut OsRng);
    let ct = cipher
        .encrypt(&nonce, Payload { msg: plain, aad })
        .map_err(|_| Error::Other("encryption failed".into()))?;
    Ok(Sealed {
        nonce: B64.encode(nonce),
        ct: B64.encode(ct),
    })
}

fn open(key: &Key, aad: &[u8], s: &Sealed) -> Option<Zeroizing<Vec<u8>>> {
    let cipher = XChaCha20Poly1305::new(key.as_ref().into());
    let nonce = B64.decode(&s.nonce).ok()?;
    if nonce.len() != 24 {
        return None;
    }
    let ct = B64.decode(&s.ct).ok()?;
    cipher
        .decrypt(XNonce::from_slice(&nonce), Payload { msg: &ct, aad })
        .ok()
        .map(Zeroizing::new)
}

impl Vault {
    /// Default Argon2id cost: 64 MiB, 3 passes (OWASP-recommended range).
    pub fn new(path: PathBuf) -> Self {
        Self::with_params(path, (64 * 1024, 3, 1))
    }

    fn with_params(path: PathBuf, kdf_params: (u32, u32, u32)) -> Self {
        let file = std::fs::read_to_string(&path).ok().and_then(|t| {
            serde_json::from_str::<VaultFile>(&t)
                .map_err(|e| {
                    // Looks like "no vault" from here on, and creating one would
                    // write over it: keep the damaged file aside for recovery.
                    let stamp = std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)
                        .map(|d| d.as_secs())
                        .unwrap_or(0);
                    let aside = path.with_extension(format!("json.broken-{stamp}"));
                    log::error!("vault file unreadable ({e}); moved to {}", aside.display());
                    let _ = std::fs::rename(&path, &aside);
                })
                .ok()
        });
        Self {
            path,
            kdf_params,
            inner: Mutex::new(Inner {
                file,
                key: None,
                last_used: Instant::now(),
                auto_lock: Some(Duration::from_secs(15 * 60)),
            }),
        }
    }

    /// `None` or zero disables auto-lock.
    pub fn set_auto_lock(&self, minutes: Option<u32>) {
        let mut i = self.inner.lock().unwrap();
        i.auto_lock = minutes
            .filter(|m| *m > 0)
            .map(|m| Duration::from_secs(m as u64 * 60));
    }

    fn expire(i: &mut Inner) {
        if let (Some(limit), Some(_)) = (i.auto_lock, &i.key) {
            if i.last_used.elapsed() > limit {
                i.key = None;
            }
        }
    }

    pub fn status(&self) -> VaultStatus {
        let mut i = self.inner.lock().unwrap();
        Self::expire(&mut i);
        VaultStatus {
            exists: i.file.is_some(),
            unlocked: i.key.is_some(),
        }
    }

    pub fn create(&self, password: &str) -> Result<()> {
        if password.is_empty() {
            return Err(Error::coded(
                "vault.empty_password",
                "the master password cannot be empty",
            ));
        }
        let mut i = self.inner.lock().unwrap();
        if i.file.is_some() {
            return Err(Error::coded(
                "vault.exists",
                "a master password is already set",
            ));
        }
        let mut salt = [0u8; 16];
        OsRng.fill_bytes(&mut salt);
        let (m, t, p) = self.kdf_params;
        let kdf = Kdf {
            m,
            t,
            p,
            salt: B64.encode(salt),
        };
        let key = derive(password, &kdf)?;
        let file = VaultFile {
            version: 1,
            verifier: seal(&key, VERIFIER_AAD, VERIFIER)?,
            kdf,
            entries: BTreeMap::new(),
        };
        write_file(&self.path, &file)?;
        i.file = Some(file);
        i.key = Some(key);
        i.last_used = Instant::now();
        Ok(())
    }

    pub fn unlock(&self, password: &str) -> Result<()> {
        let mut i = self.inner.lock().unwrap();
        let file = i.file.as_ref().ok_or_else(missing)?;
        let key = derive(password, &file.kdf)?;
        match open(&key, VERIFIER_AAD, &file.verifier) {
            Some(v) if v.as_slice() == VERIFIER => {
                i.key = Some(key);
                i.last_used = Instant::now();
                Ok(())
            }
            _ => Err(Error::coded(
                "vault.wrong_password",
                "wrong master password",
            )),
        }
    }

    pub fn lock(&self) {
        self.inner.lock().unwrap().key = None;
    }

    /// Re-encrypts every entry under a new master password.
    pub fn change_password(&self, old: &str, new: &str) -> Result<()> {
        if new.is_empty() {
            return Err(Error::coded(
                "vault.empty_password",
                "the master password cannot be empty",
            ));
        }
        self.unlock(old)?;
        let mut i = self.inner.lock().unwrap();
        let file = i.file.clone().ok_or_else(missing)?;
        let old_key = i.key.clone().ok_or_else(locked)?;
        let mut salt = [0u8; 16];
        OsRng.fill_bytes(&mut salt);
        let kdf = Kdf {
            salt: B64.encode(salt),
            ..file.kdf.clone()
        };
        let new_key = derive(new, &kdf)?;
        let mut entries = BTreeMap::new();
        for (name, sealed) in &file.entries {
            let plain = open(&old_key, name.as_bytes(), sealed)
                .ok_or_else(|| Error::Other(format!("vault entry {name} is corrupted")))?;
            entries.insert(name.clone(), seal(&new_key, name.as_bytes(), &plain)?);
        }
        let new_file = VaultFile {
            version: 1,
            verifier: seal(&new_key, VERIFIER_AAD, VERIFIER)?,
            kdf,
            entries,
        };
        write_file(&self.path, &new_file)?;
        i.file = Some(new_file);
        i.key = Some(new_key);
        i.last_used = Instant::now();
        Ok(())
    }

    /// Deletes the vault and every secret in it (for a forgotten master password).
    pub fn reset(&self) -> Result<()> {
        let mut i = self.inner.lock().unwrap();
        if self.path.exists() {
            std::fs::remove_file(&self.path)?;
        }
        i.file = None;
        i.key = None;
        Ok(())
    }

    pub fn set(&self, name: &str, value: &str) -> Result<()> {
        let mut i = self.inner.lock().unwrap();
        Self::expire(&mut i);
        let key = i.key.clone().ok_or_else(|| {
            if i.file.is_some() {
                locked()
            } else {
                missing()
            }
        })?;
        let sealed = seal(&key, name.as_bytes(), value.as_bytes())?;
        let mut file = i.file.clone().ok_or_else(missing)?;
        file.entries.insert(name.to_string(), sealed);
        write_file(&self.path, &file)?;
        i.file = Some(file);
        i.last_used = Instant::now();
        Ok(())
    }

    /// `Ok(None)` if there is no such entry; an error if the vault is locked.
    pub fn get(&self, name: &str) -> Result<Option<String>> {
        let mut i = self.inner.lock().unwrap();
        Self::expire(&mut i);
        let file = i.file.as_ref().ok_or_else(missing)?;
        let key = i.key.as_ref().ok_or_else(locked)?;
        let Some(sealed) = file.entries.get(name) else {
            return Ok(None);
        };
        let plain = open(key, name.as_bytes(), sealed)
            .ok_or_else(|| Error::Other(format!("vault entry {name} is corrupted")))?;
        i.last_used = Instant::now();
        String::from_utf8(plain.to_vec()).map(Some).map_err(other)
    }

    /// Removing needs no key: entries are dropped without being decrypted.
    pub fn remove(&self, name: &str) -> Result<()> {
        let mut i = self.inner.lock().unwrap();
        let Some(mut file) = i.file.clone() else {
            return Ok(());
        };
        if file.entries.remove(name).is_some() {
            write_file(&self.path, &file)?;
            i.file = Some(file);
        }
        Ok(())
    }
}

/// Writes atomically (temp file + rename), readable by the owner only.
fn write_file(path: &Path, file: &VaultFile) -> Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, serde_json::to_vec_pretty(file).map_err(other)?)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600))?;
    }
    std::fs::rename(&tmp, path)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_vault() -> (Vault, PathBuf) {
        let dir = std::env::temp_dir().join(format!("orbit-vault-{}", uuid::Uuid::new_v4()));
        let path = dir.join("vault.json");
        // Cheap KDF parameters keep the tests fast.
        (Vault::with_params(path.clone(), (256, 1, 1)), path)
    }

    #[test]
    fn damaged_file_is_kept_aside() {
        let dir = std::env::temp_dir().join(format!("orbit-vault-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("vault.json");
        std::fs::write(&path, "{ truncated").unwrap();
        let v = Vault::with_params(path.clone(), (8, 1, 1));
        assert!(!v.status().exists);
        v.create("pw").unwrap();
        let kept: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().contains("broken"))
            .collect();
        assert_eq!(kept.len(), 1);
        assert_eq!(
            std::fs::read_to_string(kept[0].path()).unwrap(),
            "{ truncated"
        );
    }

    #[test]
    fn lifecycle() {
        let (v, path) = temp_vault();
        assert_eq!(
            v.status(),
            VaultStatus {
                exists: false,
                unlocked: false
            }
        );
        assert_eq!(
            v.set("h:password", "x").unwrap_err().code(),
            Some("vault.missing")
        );

        v.create("master").unwrap();
        v.set("h:password", "s3cret").unwrap();
        assert_eq!(v.get("h:password").unwrap().as_deref(), Some("s3cret"));
        assert_eq!(v.get("other").unwrap(), None);

        // Nothing readable on disk.
        let raw = std::fs::read_to_string(&path).unwrap();
        assert!(!raw.contains("s3cret"));

        v.lock();
        assert_eq!(
            v.get("h:password").unwrap_err().code(),
            Some("vault.locked")
        );
        assert_eq!(
            v.unlock("wrong").unwrap_err().code(),
            Some("vault.wrong_password")
        );
        v.unlock("master").unwrap();

        // A fresh instance reads the same file.
        let v2 = Vault::with_params(path.clone(), (256, 1, 1));
        v2.unlock("master").unwrap();
        assert_eq!(v2.get("h:password").unwrap().as_deref(), Some("s3cret"));

        v.change_password("master", "new").unwrap();
        v.lock();
        assert!(v.unlock("master").is_err());
        v.unlock("new").unwrap();
        assert_eq!(v.get("h:password").unwrap().as_deref(), Some("s3cret"));

        v.lock();
        v.remove("h:password").unwrap();
        v.unlock("new").unwrap();
        assert_eq!(v.get("h:password").unwrap(), None);

        v.reset().unwrap();
        assert!(!path.exists());
        assert_eq!(
            v.status(),
            VaultStatus {
                exists: false,
                unlocked: false
            }
        );
    }

    #[test]
    fn entries_are_bound_to_their_name() {
        let (v, path) = temp_vault();
        v.create("m").unwrap();
        v.set("a:password", "alpha").unwrap();
        v.set("b:password", "beta").unwrap();
        // Swap ciphertexts on disk: decryption must fail instead of leaking the wrong secret.
        let mut f: VaultFile =
            serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        let a = f.entries["a:password"].clone();
        let b = f.entries["b:password"].clone();
        f.entries.insert("a:password".into(), b);
        f.entries.insert("b:password".into(), a);
        std::fs::write(&path, serde_json::to_vec(&f).unwrap()).unwrap();
        let v2 = Vault::with_params(path, (256, 1, 1));
        v2.unlock("m").unwrap();
        assert!(v2.get("a:password").is_err());
    }

    #[test]
    fn auto_lock() {
        let (v, _) = temp_vault();
        v.create("m").unwrap();
        v.inner.lock().unwrap().auto_lock = Some(Duration::from_millis(10));
        std::thread::sleep(Duration::from_millis(30));
        assert!(!v.status().unlocked);
    }
}

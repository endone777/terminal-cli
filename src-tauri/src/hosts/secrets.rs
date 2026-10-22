//! Host passwords and key passphrases, kept in the encrypted [`Vault`].

use crate::error::Result;
use crate::vault::Vault;

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SecretKind {
    Password,
    Passphrase,
}

fn name(host_id: &str, kind: SecretKind) -> String {
    let k = match kind {
        SecretKind::Password => "password",
        SecretKind::Passphrase => "passphrase",
    };
    format!("host:{host_id}:{k}")
}

pub fn set(vault: &Vault, host_id: &str, kind: SecretKind, value: &str) -> Result<()> {
    vault.set(&name(host_id, kind), value)
}

/// `None` when the secret is missing or the vault is locked.
pub fn get(vault: &Vault, host_id: &str, kind: SecretKind) -> Option<String> {
    vault.get(&name(host_id, kind)).ok().flatten()
}

pub fn delete(vault: &Vault, host_id: &str, kind: SecretKind) -> Result<()> {
    vault.remove(&name(host_id, kind))
}

pub fn delete_all(vault: &Vault, host_id: &str) -> Result<()> {
    delete(vault, host_id, SecretKind::Password)?;
    delete(vault, host_id, SecretKind::Passphrase)
}

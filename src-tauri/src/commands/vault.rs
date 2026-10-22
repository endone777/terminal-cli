//! Master-password vault commands. Key derivation is slow on purpose, so the
//! commands that derive a key run on a blocking thread.

use std::sync::Arc;

use tauri::State;

use crate::error::{other, Result};
use crate::hosts::store::HostStore;
use crate::vault::{Vault, VaultStatus};

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tokio::task::spawn_blocking(f).await.map_err(other)?
}

#[tauri::command]
pub fn vault_status(vault: State<'_, Arc<Vault>>) -> VaultStatus {
    vault.status()
}

#[tauri::command]
pub async fn vault_create(vault: State<'_, Arc<Vault>>, password: String) -> Result<()> {
    let v = vault.inner().clone();
    blocking(move || v.create(&password)).await
}

#[tauri::command]
pub async fn vault_unlock(vault: State<'_, Arc<Vault>>, password: String) -> Result<()> {
    let v = vault.inner().clone();
    blocking(move || v.unlock(&password)).await
}

#[tauri::command]
pub fn vault_lock(vault: State<'_, Arc<Vault>>) {
    vault.lock();
}

#[tauri::command]
pub async fn vault_change_password(
    vault: State<'_, Arc<Vault>>,
    old: String,
    new: String,
) -> Result<()> {
    let v = vault.inner().clone();
    blocking(move || v.change_password(&old, &new)).await
}

/// Forgets the master password and every saved secret.
#[tauri::command]
pub fn vault_reset(vault: State<'_, Arc<Vault>>, hosts: State<'_, Arc<HostStore>>) -> Result<()> {
    vault.reset()?;
    hosts.clear_secret_flags()
}

#[tauri::command]
pub fn vault_set_auto_lock(vault: State<'_, Arc<Vault>>, minutes: Option<u32>) {
    vault.set_auto_lock(minutes);
}

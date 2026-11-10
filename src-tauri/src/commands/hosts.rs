use std::sync::Arc;

use tauri::State;

use crate::error::{Error, Result};
use crate::hosts::folders::Folder;
use crate::hosts::import;
use crate::hosts::secrets::{self, SecretKind};
use crate::hosts::store::{Host, HostStore};
use crate::ssh::config;
use crate::vault::Vault;

#[tauri::command]
pub fn hosts_list(store: State<'_, Arc<HostStore>>) -> Result<Vec<Host>> {
    store.list()
}

#[tauri::command]
pub fn hosts_save(store: State<'_, Arc<HostStore>>, host: Host) -> Result<Host> {
    store.save(host)
}

#[tauri::command]
pub fn hosts_delete(
    store: State<'_, Arc<HostStore>>,
    vault: State<'_, Arc<Vault>>,
    id: String,
) -> Result<()> {
    store.delete(&id)?;
    secrets::delete_all(&vault, &id)
}

#[tauri::command]
pub fn hosts_import_ssh_config(store: State<'_, Arc<HostStore>>) -> Result<usize> {
    let path = config::default_path().ok_or_else(|| Error::Other("no home directory".into()))?;
    if !path.exists() {
        return Err(Error::Other(format!("{} not found", path.display())));
    }
    import::import(&store, &config::load(&path))
}

/// Saves (or with `value: null` forgets) a host's password or key passphrase.
/// Fails with `vault.missing` / `vault.locked` until the vault is set up and unlocked.
#[tauri::command]
pub fn hosts_set_secret(
    store: State<'_, Arc<HostStore>>,
    vault: State<'_, Arc<Vault>>,
    id: String,
    kind: SecretKind,
    value: Option<String>,
) -> Result<()> {
    store.get(&id)?;
    match value.filter(|v| !v.is_empty()) {
        Some(v) => {
            secrets::set(&vault, &id, kind, &v)?;
            store.set_secret_flag(&id, kind, true)
        }
        None => {
            secrets::delete(&vault, &id, kind)?;
            store.set_secret_flag(&id, kind, false)
        }
    }
}

#[tauri::command]
pub fn folders_list(store: State<'_, Arc<HostStore>>) -> Result<Vec<Folder>> {
    store.folders()
}

#[tauri::command]
pub fn folders_save(store: State<'_, Arc<HostStore>>, folder: Folder) -> Result<Folder> {
    store.save_folder(folder)
}

/// Renames or moves a folder with its subfolders and hosts.
#[tauri::command]
pub fn folders_move(store: State<'_, Arc<HostStore>>, from: String, to: String) -> Result<()> {
    store.move_folder(&from, &to)
}

/// Deletes a folder; what was inside moves up one level.
#[tauri::command]
pub fn folders_delete(store: State<'_, Arc<HostStore>>, path: String) -> Result<()> {
    store.delete_folder(&path)
}

/// Puts hosts into a folder in this order (drag and drop).
#[tauri::command]
pub fn hosts_arrange(
    store: State<'_, Arc<HostStore>>,
    folder: String,
    ids: Vec<String>,
) -> Result<()> {
    store.arrange_hosts(&folder, &ids)
}

/// Pins a host to the top of the sidebar, or unpins it.
#[tauri::command]
pub fn hosts_set_favorite(
    store: State<'_, Arc<HostStore>>,
    id: String,
    favorite: bool,
) -> Result<()> {
    store.set_favorite(&id, favorite)
}

/// Orders sibling folders (drag and drop).
#[tauri::command]
pub fn folders_arrange(store: State<'_, Arc<HostStore>>, paths: Vec<String>) -> Result<()> {
    store.arrange_folders(&paths)
}

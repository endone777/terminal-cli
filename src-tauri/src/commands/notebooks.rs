//! Commands for notebooks (Markdown runbooks).

use std::sync::Arc;

use tauri::State;

use crate::error::Result;
use crate::notebooks::{NotebookInfo, Notebooks};

#[tauri::command]
pub fn notebooks_list(nb: State<'_, Arc<Notebooks>>) -> Result<Vec<NotebookInfo>> {
    nb.list()
}

#[tauri::command]
pub fn notebook_load(nb: State<'_, Arc<Notebooks>>, id: String) -> Result<String> {
    nb.load(&id)
}

/// Saves a notebook and returns its id (new notebooks are named after their title).
#[tauri::command]
pub fn notebook_save(
    nb: State<'_, Arc<Notebooks>>,
    id: Option<String>,
    content: String,
) -> Result<String> {
    nb.save(id.as_deref(), &content)
}

#[tauri::command]
pub fn notebook_delete(nb: State<'_, Arc<Notebooks>>, id: String) -> Result<()> {
    nb.delete(&id)
}

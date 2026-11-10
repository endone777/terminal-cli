mod commands;
mod complete;
mod config;
mod db;
mod error;
mod history;
mod hosts;
mod metrics;
mod notebooks;
mod platform;
mod runner;
mod session;
mod sftp;
mod ssh;
mod vault;
mod vnc;

use std::sync::Arc;

use history::snippets::SnippetStore;
use history::store::HistoryStore;
use hosts::store::HostStore;
use session::SessionManager;
use ssh::prompts::PromptBroker;
use vault::Vault;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(target_os = "linux")]
    platform::tune_webkit(&config::load().appearance.gpu);

    let hosts = HostStore::open(&config::config_dir().join("orbit.db"))
        .or_else(|e| {
            log::error!("cannot open host database: {e}; using an in-memory store");
            HostStore::in_memory()
        })
        .expect("host store");

    let db_path = config::config_dir().join("orbit.db");
    let history = HistoryStore::open(&db_path)
        .or_else(|_| HistoryStore::in_memory())
        .expect("history store");
    let snippets = SnippetStore::open(&db_path)
        .or_else(|_| SnippetStore::in_memory())
        .expect("snippet store");

    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder.menu(mac_menu);
    builder
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .manage(Arc::new(SessionManager::default()))
        .manage(Arc::new(hosts))
        .manage(Arc::new(PromptBroker::default()))
        .manage(Arc::new(commands::sftp::SftpHub::default()))
        .manage(Arc::new(history))
        .manage(Arc::new(snippets))
        .manage(Arc::new(commands::metrics::MetricsHub::default()))
        .manage(Arc::new(vnc::session::VncHub::default()))
        .manage(Arc::new(commands::plugins::Runs::default()))
        .manage(Arc::new(db::DbHub::default()))
        .manage(Arc::new(notebooks::Notebooks::new(
            notebooks::Notebooks::default_dir(),
        )))
        .manage(Arc::new(Vault::new(
            config::config_dir().join("vault.json"),
        )))
        .invoke_handler(tauri::generate_handler![
            commands::list_shells,
            commands::session_spawn_local,
            commands::session_write,
            commands::session_type_password,
            commands::session_resize,
            commands::session_close,
            commands::config_load,
            commands::config_save,
            commands::themes_list_user,
            commands::config_dir,
            commands::frontend_log,
            commands::state_load,
            commands::state_save,
            commands::file_read_text,
            commands::file_write_text,
            commands::file_append_text,
            commands::platform_info,
            commands::ssh::session_spawn_ssh,
            commands::ssh::ssh_prompt_reply,
            commands::ssh::ssh_config_aliases,
            commands::hosts::hosts_list,
            commands::hosts::hosts_save,
            commands::hosts::hosts_delete,
            commands::hosts::hosts_import_ssh_config,
            commands::hosts::hosts_set_secret,
            commands::hosts::folders_list,
            commands::hosts::folders_save,
            commands::hosts::folders_move,
            commands::hosts::folders_delete,
            commands::hosts::hosts_arrange,
            commands::hosts::hosts_set_favorite,
            commands::hosts::folders_arrange,
            commands::suggest::history_record,
            commands::suggest::history_search,
            commands::suggest::history_delete,
            commands::suggest::history_result,
            commands::suggest::history_browse,
            commands::suggest::history_import_local,
            commands::suggest::history_import_remote,
            commands::suggest::complete_path,
            commands::suggest::session_cwd,
            commands::suggest::ssh_integration_bootstrap,
            commands::suggest::list_executables,
            commands::suggest::capture_choices,
            commands::plugins::plugin_run,
            commands::plugins::plugin_cancel,
            commands::db::db_connect,
            commands::db::db_query,
            commands::db::db_cancel,
            commands::db::db_schema,
            commands::db::db_close,
            commands::db::db_parse_url,
            commands::vnc::vnc_connect,
            commands::vnc::vnc_key,
            commands::vnc::vnc_pointer,
            commands::vnc::vnc_clipboard,
            commands::vnc::vnc_refresh,
            commands::vnc::vnc_close,
            commands::vnc::keyboard_grab,
            commands::notebooks::notebooks_list,
            commands::notebooks::notebook_load,
            commands::notebooks::notebook_save,
            commands::notebooks::notebook_delete,
            commands::suggest::snippets_list,
            commands::suggest::snippets_save,
            commands::suggest::snippets_delete,
            commands::suggest::snippets_mark_used,
            commands::sftp::sftp_list,
            commands::sftp::sftp_mkdir,
            commands::sftp::sftp_rename,
            commands::sftp::sftp_remove,
            commands::sftp::sftp_chmod,
            commands::sftp::sftp_download,
            commands::sftp::sftp_upload,
            commands::sftp::sftp_copy,
            commands::sftp::sftp_read,
            commands::sftp::sftp_stat,
            commands::sftp::transfer_cancel,
            commands::sftp::sftp_edit,
            commands::sftp::sftp_edit_stop,
            commands::metrics::metrics_subscribe,
            commands::metrics::metrics_unsubscribe,
            commands::vault::vault_status,
            commands::vault::vault_create,
            commands::vault::vault_unlock,
            commands::vault::vault_lock,
            commands::vault::vault_change_password,
            commands::vault::vault_reset,
            commands::vault::vault_set_auto_lock,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Orbit")
        .run(|app, event| {
            // Exit once the last window is gone, even if PTY readers or metric
            // tasks are still blocked on I/O.
            if let tauri::RunEvent::WindowEvent {
                label,
                event: tauri::WindowEvent::Destroyed,
                ..
            } = event
            {
                if label == "main" {
                    app.exit(0);
                }
            }
        });
}

/// The default macOS menu without "Close Window": its ⌘W would close the whole
/// window with every session, where the app closes the current tab instead.
#[cfg(target_os = "macos")]
fn mac_menu<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> tauri::Result<tauri::menu::Menu<R>> {
    use tauri::menu::{AboutMetadata, Menu, PredefinedMenuItem as P, Submenu};
    let name = app.package_info().name.clone();
    Menu::with_items(
        app,
        &[
            &Submenu::with_items(
                app,
                &name,
                true,
                &[
                    &P::about(app, None, Some(AboutMetadata::default()))?,
                    &P::separator(app)?,
                    &P::services(app, None)?,
                    &P::separator(app)?,
                    &P::hide(app, None)?,
                    &P::hide_others(app, None)?,
                    &P::show_all(app, None)?,
                    &P::separator(app)?,
                    &P::quit(app, None)?,
                ],
            )?,
            &Submenu::with_items(
                app,
                "Edit",
                true,
                &[
                    &P::undo(app, None)?,
                    &P::redo(app, None)?,
                    &P::separator(app)?,
                    &P::cut(app, None)?,
                    &P::copy(app, None)?,
                    &P::paste(app, None)?,
                    &P::select_all(app, None)?,
                ],
            )?,
            &Submenu::with_items(
                app,
                "Window",
                true,
                &[
                    &P::minimize(app, None)?,
                    &P::maximize(app, None)?,
                    &P::separator(app)?,
                    &P::fullscreen(app, None)?,
                ],
            )?,
        ],
    )
}

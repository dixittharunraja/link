// The web portal: sending files to and receiving them from a browser.

use super::*;

// The phone's picker gives provider documents, named by their provider; it has no folder choice.
#[cfg(mobile)]
#[tauri::command]
pub async fn pick_portal_files(mode: String, app: tauri::AppHandle, state: State<'_, AppState>) -> CmdResult<Vec<serde_json::Value>> {
    use tauri_plugin_dialog::DialogExt;
    if mode == "directory" {
        return Err(LinkError::unsupported("Sending a folder from the phone is not available. Choose its files instead."));
    }
    let picked = on_dialog_thread(move || app.dialog().file().blocking_pick_files()).await?;
    let uris: Vec<String> = picked.unwrap_or_default().into_iter().map(|p| p.to_string()).collect();
    let storage = state.device_manager.platform().storage.clone();
    let named = crate::core::platform::blocking(move || {
        uris.into_iter()
            .map(|uri| {
                let name = storage.describe(uri.clone()).map(|d| d.name).unwrap_or_else(|| uri.rsplit('/').next().unwrap_or("file").to_string());
                serde_json::json!({ "localPath": uri, "relPath": name })
            })
            .collect()
    });
    Ok(named.await.unwrap_or_default())
}

#[cfg(desktop)]
#[tauri::command]
pub async fn pick_portal_files(mode: String, app: tauri::AppHandle) -> CmdResult<Vec<serde_json::Value>> {
    use tauri_plugin_dialog::DialogExt;
    // Expanding picked folders walks the disk, so it stays on the dialog's thread too.
    on_dialog_thread(move || {
        let dialog = app.dialog().file();
        let picked = if mode == "directory" { dialog.blocking_pick_folders() } else { dialog.blocking_pick_files() };
        let paths = picked.unwrap_or_default().into_iter().filter_map(|p| p.into_path().ok()).collect();
        crate::core::portal::expand_picked(paths)
    })
    .await
}

// The phone has no folder picker: what it receives goes to Link/Downloads.
#[cfg(mobile)]
#[tauri::command]
pub async fn pick_portal_save_dir(state: State<'_, AppState>) -> CmdResult<Option<String>> {
    Ok(Some(super::files::phone_save_dir(&state).await?.display().to_string()))
}

#[cfg(desktop)]
#[tauri::command]
pub async fn pick_portal_save_dir(app: tauri::AppHandle, state: State<'_, AppState>) -> CmdResult<Option<String>> {
    use tauri_plugin_dialog::DialogExt;
    let picked = on_dialog_thread(move || {
        let mut dialog = app.dialog().file().set_title("Choose where to save the incoming files");
        if let Some(downloads) = dirs::download_dir() {
            dialog = dialog.set_directory(downloads);
        }
        dialog.blocking_pick_folder()
    })
    .await?;
    Ok(remember_pick(&state, picked.and_then(|p| p.into_path().ok())))
}

#[tauri::command]
pub async fn start_portal_receive(web_mode: Option<bool>, state: State<'_, AppState>) -> CmdResult<serde_json::Value> {
    Ok(match state.device_manager.start_portal_receive(web_mode.unwrap_or(false)).await {
        Ok(started) => started,
        Err(error) => serde_json::json!({ "started": false, "error": error }),
    })
}

#[tauri::command]
pub async fn end_portal_receive(state: State<'_, AppState>) -> CmdResult<()> {
    state.device_manager.stop_portal_receive().await;
    Ok(())
}

// The PIN timer is paused first, so choosing a save folder can't race the 30 s confirmation window.
#[tauri::command]
pub async fn hold_portal_guest(conn_id: String, state: State<'_, AppState>) -> CmdResult<()> {
    state.device_manager.features.guests.hold(&conn_id);
    Ok(())
}

#[tauri::command]
pub async fn accept_portal_guest(conn_id: String, save_dir: Option<String>, state: State<'_, AppState>) -> CmdResult<()> {
    let save_dir = match save_dir.filter(|d| !d.is_empty()) {
        Some(dir) => Some(state.device_manager.files.picks.check_destination(&dir, &state.device_manager.platform().save_dir)?.display().to_string()),
        None => None,
    };
    state.device_manager.accept_portal_guest(&conn_id, save_dir);
    Ok(())
}

guest_decision!(reject_portal_guest, crate::core::guest::Decision::Reject);
guest_decision!(block_portal_guest, crate::core::guest::Decision::Block);

#[tauri::command]
pub async fn disconnect_portal_connection(conn_id: String, state: State<'_, AppState>) -> CmdResult<()> {
    state.device_manager.disconnect_portal_connection(&conn_id).await;
    Ok(())
}

#[tauri::command]
pub async fn set_portal_downloads(files: Vec<crate::core::portal::PortalFile>, state: State<'_, AppState>) -> CmdResult<()> {
    check_portal_sources(&files, &state.device_manager.own_dirs())?;
    state.device_manager.set_portal_downloads(files).await;
    Ok(())
}

#[tauri::command]
pub async fn request_portal_download(file_id: String, save_dir: Option<String>, state: State<'_, AppState>) -> CmdResult<()> {
    let save_dir = match save_dir.filter(|d| !d.is_empty()) {
        Some(dir) => Some(state.device_manager.files.picks.check_destination(&dir, &state.device_manager.platform().save_dir)?.display().to_string()),
        None => None,
    };
    state.device_manager.request_portal_download(file_id, save_dir).await;
    Ok(())
}

#[tauri::command]
pub async fn join_portal_guest(host: String, files: Vec<crate::core::portal::PortalFile>, state: State<'_, AppState>) -> CmdResult<()> {
    check_portal_sources(&files, &state.device_manager.own_dirs())?;
    state.device_manager.join_portal_guest(&host, files).await
}

fn check_portal_sources(files: &[crate::core::portal::PortalFile], own_dirs: &[std::path::PathBuf]) -> CmdResult<()> {
    files.iter().try_for_each(|f| crate::core::picked::check_source(std::path::Path::new(&f.local_path), own_dirs))
}

#[tauri::command]
pub async fn leave_portal_send(state: State<'_, AppState>) -> CmdResult<()> {
    state.device_manager.leave_portal_send().await;
    Ok(())
}

#[tauri::command]
pub async fn get_portal_status(state: State<'_, AppState>) -> CmdResult<serde_json::Value> {
    Ok(state.device_manager.portal_status())
}

// ---- audio sink and remote mic ----

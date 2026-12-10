// Browsing and moving files on other devices, mounting them as drives, opening links, shares, recent photos.

use super::*;

#[tauri::command]
pub async fn fs_request(
    device_id: String,
    action: String,
    args: serde_json::Value,
    state: State<'_, AppState>,
) -> CmdResult<serde_json::Value> {
    state.device_manager.fs_request(&device_id, &action, args).await
}

#[tauri::command]
pub async fn fs_read(device_id: String, path: String, offset: u64, length: u64, state: State<'_, AppState>) -> CmdResult<String> {
    let bytes = state.device_manager.fs_read(&device_id, &path, offset, length).await?;
    Ok(base64::Engine::encode(&base64::engine::general_purpose::STANDARD, bytes))
}

#[tauri::command]
pub async fn fs_download_file(device_id: String, remote_path: String, local_path: String, state: State<'_, AppState>) -> CmdResult<bool> {
    // Only where the user chose in a dialog (core/picked.rs), never a path the page made up.
    let local_path = state.device_manager.files.picks.check_destination(&local_path, &state.device_manager.platform().save_dir)?;
    state.device_manager.fs_download(&device_id, &remote_path, &local_path.to_string_lossy()).await
}

#[tauri::command]
pub async fn fs_upload_item(device_id: String, local_path: String, remote_parent_path: String, state: State<'_, AppState>) -> CmdResult<bool> {
    crate::core::picked::check_source(std::path::Path::new(&local_path), &state.device_manager.own_dirs())?;
    state.device_manager.fs_upload(&device_id, &local_path, &remote_parent_path).await
}

#[tauri::command]
pub async fn fs_cancel_transfer(transfer_id: String, state: State<'_, AppState>) -> CmdResult<bool> {
    Ok(state.device_manager.cancel_transfer(&transfer_id))
}

#[tauri::command]
pub async fn fs_open_document(device_id: String, remote_path: String, state: State<'_, AppState>) -> CmdResult<bool> {
    state.device_manager.fs_open_document(&device_id, &remote_path).await
}

#[tauri::command]
pub async fn fs_get_stream_url(device_id: String, remote_path: String, state: State<'_, AppState>) -> CmdResult<String> {
    state.device_manager.fs_stream_url(&device_id, &remote_path).await
}

// Hands a stream URL this app minted (loopback only) to the system's default handler.
#[tauri::command]
pub async fn open_external(target: String, state: State<'_, AppState>) -> CmdResult<serde_json::Value> {
    // The local file stream, plus the few fixed sites the UI links to (the virtual audio cable driver page,
    // this project, the VLC download page, and an OpenStreetMap link for a device location). Parsed, not
    // prefix-matched, and opened without a command interpreter (fs_transfer::open_url).
    let url = crate::core::fs_transfer::check_external_url(&target)?;
    crate::core::fs_transfer::open_url(&*state.device_manager.platform().shell, &url)?;
    Ok(serde_json::json!({ "method": "browser" }))
}

#[cfg(desktop)]
#[tauri::command]
pub async fn fs_pick_save_path(default_name: String, app: tauri::AppHandle, state: State<'_, AppState>) -> CmdResult<Option<String>> {
    use tauri_plugin_dialog::DialogExt;
    let picked = on_dialog_thread(move || app.dialog().file().set_file_name(default_name).blocking_save_file()).await?;
    Ok(remember_pick(&state, picked.and_then(|p| p.into_path().ok())))
}

#[cfg(desktop)]
#[tauri::command]
pub async fn fs_pick_save_directory(app: tauri::AppHandle, state: State<'_, AppState>) -> CmdResult<Option<String>> {
    use tauri_plugin_dialog::DialogExt;
    let picked = on_dialog_thread(move || app.dialog().file().set_title("Choose where to save the folder").blocking_pick_folder()).await?;
    Ok(remember_pick(&state, picked.and_then(|p| p.into_path().ok())))
}

// The phone has no save dialog: what it receives goes to its download folder (Link/Downloads), which the
// destination check allows, under a name of its own.
#[cfg(mobile)]
#[tauri::command]
pub async fn fs_pick_save_path(default_name: String, state: State<'_, AppState>) -> CmdResult<Option<String>> {
    let dir = phone_save_dir(&state).await?;
    Ok(Some(crate::core::fs_transfer::save_path(&dir, &default_name).display().to_string()))
}

#[cfg(mobile)]
#[tauri::command]
pub async fn fs_pick_save_directory(state: State<'_, AppState>) -> CmdResult<Option<String>> {
    Ok(Some(phone_save_dir(&state).await?.display().to_string()))
}

#[cfg(mobile)]
pub(super) async fn phone_save_dir(state: &AppState) -> CmdResult<std::path::PathBuf> {
    let dir = state.device_manager.platform().save_dir.clone();
    tokio::fs::create_dir_all(&dir).await.map_err(LinkError::other)?;
    Ok(dir)
}

/// Files (paths on a PC, provider documents on the phone) the user chose to send. The phone's picker has no
/// folder choice that the core could read, so a folder is sent from a PC only.
#[tauri::command]
pub async fn fs_pick_upload_items(mode: String, app: tauri::AppHandle) -> CmdResult<Vec<String>> {
    use tauri_plugin_dialog::DialogExt;
    let picked = on_dialog_thread(move || {
        let dialog = app.dialog().file();
        if mode != "directory" {
            return Ok::<_, LinkError>(dialog.set_title("Select files to upload").blocking_pick_files());
        }
        #[cfg(mobile)]
        return Err(LinkError::unsupported("Sending a folder from the phone is not available. Choose its files instead."));
        #[cfg(desktop)]
        Ok(dialog.set_title("Select folders to upload").blocking_pick_folders())
    })
    .await??;
    Ok(picked.unwrap_or_default().into_iter().map(|p| p.to_string()).collect())
}

#[cfg(desktop)]
#[tauri::command]
pub async fn fs_mount_device(device_id: String, state: State<'_, AppState>) -> CmdResult<bool> {
    state.device_manager.set_mount_enabled(&device_id, true);
    state.device_manager.mount_device(&device_id).await?;
    Ok(true)
}

#[cfg(desktop)]
#[tauri::command]
pub async fn fs_unmount_device(device_id: String, state: State<'_, AppState>) -> CmdResult<bool> {
    state.device_manager.set_mount_enabled(&device_id, false);
    state.device_manager.unmount_device(&device_id).await;
    Ok(true)
}

#[cfg(desktop)]
#[tauri::command]
pub async fn get_device_mount_config(device_id: String, state: State<'_, AppState>) -> CmdResult<serde_json::Value> {
    Ok(state.device_manager.mount_config(&device_id).await)
}

#[cfg(desktop)]
#[tauri::command]
pub async fn set_device_mount_letter(device_id: String, drive_letter: String, state: State<'_, AppState>) -> CmdResult<serde_json::Value> {
    state.device_manager.set_drive_letter(&device_id, &drive_letter).await;
    Ok(serde_json::json!({ "success": true }))
}

// ---- guest sessions (untrusted devices) ----

/// Accepts an offer of files from a paired device; the files go into the folder the user chose.
#[tauri::command]
pub async fn accept_share(transfer_id: String, save_dir: String, state: State<'_, AppState>) -> CmdResult<()> {
    let save_dir = state.device_manager.files.picks.check_destination(&save_dir, &state.device_manager.platform().save_dir)?;
    state.device_manager.accept_share(&transfer_id, &save_dir.to_string_lossy()).await
}

#[tauri::command]
pub async fn reject_share(transfer_id: String, state: State<'_, AppState>) -> CmdResult<()> {
    state.device_manager.reject_share(&transfer_id).await;
    Ok(())
}

/// Offers files or folders on this PC to a paired device.
#[tauri::command]
pub async fn send_files(device_id: String, paths: Vec<String>, state: State<'_, AppState>) -> CmdResult<String> {
    for path in &paths {
        crate::core::picked::check_source(std::path::Path::new(path), &state.device_manager.own_dirs())?;
    }
    state.device_manager.send_files(&device_id, paths).await
}

// ---- Recent photos (the strip on a paired phone's card): listed and previewed on demand, nothing stored here ----

/// The newest photos on a paired phone: [{ path, name, size, modified }], newest first. `before` (ms) continues a page.
#[tauri::command]
pub async fn get_recent_photos(device_id: String, limit: Option<u32>, before: Option<i64>, state: State<'_, AppState>) -> CmdResult<serde_json::Value> {
    state.device_manager.recent_photos(&device_id, limit.unwrap_or(30), before).await
}

/// A small JPEG of one photo or image file as a data URL. `size` and `mtime` (from the caller's
/// listing) key the disk cache; without them the file is stat'ed first.
#[tauri::command]
pub async fn get_photo_thumbnail(device_id: String, path: String, size: Option<u64>, mtime: Option<u64>, max: Option<u32>, state: State<'_, AppState>) -> CmdResult<String> {
    state.device_manager.photo_thumbnail(&device_id, &path, size.zip(mtime), max).await
}

/// Puts one photo on this PC's clipboard as an image.
#[cfg(desktop)]
#[tauri::command]
pub async fn copy_photo_to_clipboard(device_id: String, path: String, state: State<'_, AppState>) -> CmdResult<()> {
    state.device_manager.copy_photo_to_clipboard(&device_id, &path).await
}

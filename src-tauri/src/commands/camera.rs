// The virtual webcam and the H.264 component it may need.

use super::*;

#[tauri::command]
pub fn vcam_status(state: State<'_, AppState>) -> serde_json::Value {
    state.device_manager.platform().drivers.camera.status()
}

#[tauri::command]
pub async fn vcam_start(state: State<'_, AppState>) -> CmdResult<serde_json::Value> {
    // Registration waits on a UAC prompt, so it must not run on the async executor.
    let camera = state.device_manager.platform().drivers.camera.clone();
    tokio::task::spawn_blocking(move || camera.start()).await.map_err(|e| LinkError::from(e.to_string()))?
}

#[tauri::command]
pub fn vcam_stop(state: State<'_, AppState>) {
    state.device_manager.platform().drivers.camera.stop();
}

/// Starts receiving a phone's camera natively (no WebView, no JPEG); fails when the H.264 component is
/// missing.
#[tauri::command]
pub async fn vcam_native_start(device_id: String, state: State<'_, AppState>) -> CmdResult<()> {
    state.device_manager.start_camera_rx(&device_id).await
}

#[tauri::command]
pub async fn vcam_native_stop(device_id: String, state: State<'_, AppState>) -> CmdResult<()> {
    state.device_manager.stop_camera_rx(&device_id).await;
    Ok(())
}

/// `{ available, offered, live, error }` for the phone's native camera session.
#[tauri::command]
pub async fn vcam_native_status(device_id: String, state: State<'_, AppState>) -> CmdResult<serde_json::Value> {
    Ok(state.device_manager.camera_rx_status(&device_id).await)
}

/// How the natively received picture is placed on the virtual camera (the Camera panel's choices).
#[tauri::command]
pub fn vcam_native_config(mirror: bool, fill: bool, zoom: f64) {
    crate::core::camera_rx::set_compose(crate::core::camera_rx::Compose { mirror, fill, zoom: zoom as f32 });
}

/// The Camera panel's preview: the newest JPEG (8-byte picture number first), empty if nothing is newer
/// than `since`. Polling it is what makes Rust produce previews at all.
#[tauri::command]
pub fn camera_preview_frame(since: u64) -> tauri::ipc::Response {
    tauri::ipc::Response::new(crate::core::camera_rx::preview_frame(since))
}

/// Opens the virtual camera if it is already installed (never prompts for administrator rights).
#[tauri::command]
pub fn vcam_open(state: State<'_, AppState>) -> CmdResult<serde_json::Value> {
    state.device_manager.platform().drivers.camera.open()
}

/// Whether another program currently has the virtual camera open.
#[tauri::command]
pub fn vcam_connected(state: State<'_, AppState>) -> bool {
    state.device_manager.platform().drivers.camera.connected()
}

/// Lets the UI write a line to the app log (Link.log), for diagnosing the virtual camera.
#[tauri::command]
pub fn vcam_log(message: String) {
    log::info!("[VCam] {}", message);
}

// ---- the H.264 component (Cisco's OpenH264 library, downloaded on first use) ----

#[tauri::command]
pub fn h264_status(state: State<'_, AppState>) -> serde_json::Value {
    crate::core::openh264_lib::status(&state.device_manager.stores.config_dir)
}

/// Downloads and verifies the component. Only called after the user agrees in the UI.
#[tauri::command]
pub async fn h264_install(state: State<'_, AppState>) -> CmdResult<serde_json::Value> {
    let dir = state.device_manager.stores.config_dir.clone();
    let status_dir = dir.clone();
    tokio::task::spawn_blocking(move || crate::core::openh264_lib::install(&dir)).await.map_err(|e| e.to_string())??;
    Ok(crate::core::openh264_lib::status(&status_dir))
}

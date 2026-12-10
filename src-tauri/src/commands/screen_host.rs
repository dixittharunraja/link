// Sharing this device's screen or camera with a device its user chose (a phone; a PC shares on request).

use super::*;
use crate::core::platform::VideoSource;

#[tauri::command]
pub async fn host_screen(device_id: String, state: State<'_, AppState>) -> CmdResult<bool> {
    Ok(state.device_manager.host_stream(&device_id, VideoSource::Screen { extended: false }).await)
}

#[tauri::command]
pub async fn host_camera(device_id: String, facing: Option<String>, state: State<'_, AppState>) -> CmdResult<bool> {
    let front = facing.as_deref() == Some("front");
    Ok(state.device_manager.host_stream(&device_id, VideoSource::Camera { front }).await)
}

#[tauri::command]
pub async fn stop_screen_host(state: State<'_, AppState>) -> CmdResult<()> {
    state.device_manager.stop_hosted_streams().await;
    Ok(())
}

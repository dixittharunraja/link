// Drawing the presenter's dot over other apps: whether this device may, and asking the user (a phone's
// "display over other apps"; a PC always may).

use super::*;

#[tauri::command]
pub async fn check_overlay_permission(state: State<'_, AppState>) -> CmdResult<serde_json::Value> {
    let controls = state.device_manager.platform().controls.clone();
    let enabled = crate::core::platform::blocking(move || controls.overlay_allowed()).await.unwrap_or(false);
    Ok(serde_json::json!({ "enabled": enabled }))
}

#[tauri::command]
pub async fn request_overlay_permission(state: State<'_, AppState>) -> CmdResult<()> {
    let controls = state.device_manager.platform().controls.clone();
    crate::core::platform::blocking(move || controls.request_overlay()).await;
    Ok(())
}

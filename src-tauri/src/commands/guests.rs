// Guest sessions: input guests (presenter, touchpad, remote control, extend screen), the joystick, the walkie-talkie.

#[allow(unused_imports)]
use super::*;

#[tauri::command]
pub async fn get_input_guest_status(state: State<'_, AppState>) -> CmdResult<serde_json::Value> {
    Ok(state.device_manager.input_guest_roster().await)
}

#[tauri::command]
pub async fn kick_input_guest(ip: String, state: State<'_, AppState>) -> CmdResult<()> {
    state.device_manager.kick_input(&ip).await;
    Ok(())
}

guest_decision!(accept_input_guest, crate::core::guest::Decision::Accept);
guest_decision!(reject_input_guest, crate::core::guest::Decision::Reject);
guest_decision!(block_input_guest, crate::core::guest::Decision::Block);
guest_decision!(accept_joystick_guest, crate::core::guest::Decision::Accept);
guest_decision!(reject_joystick_guest, crate::core::guest::Decision::Reject);
guest_decision!(block_joystick_guest, crate::core::guest::Decision::Block);
guest_decision!(accept_walkie_talkie_guest, crate::core::guest::Decision::Accept);
guest_decision!(reject_walkie_talkie_guest, crate::core::guest::Decision::Reject);

#[tauri::command]
pub async fn get_joystick_status(state: State<'_, AppState>) -> CmdResult<serde_json::Value> {
    Ok(state.device_manager.joystick_status().await)
}

#[tauri::command]
pub async fn check_joystick_driver(state: State<'_, AppState>) -> CmdResult<serde_json::Value> {
    Ok(state.device_manager.check_joystick_driver().await)
}

#[tauri::command]
pub async fn kick_joystick_controller(ip: String, state: State<'_, AppState>) -> CmdResult<()> {
    state.device_manager.joystick_bye(&ip, "kicked").await;
    Ok(())
}

#[tauri::command]
pub async fn block_joystick_controller(ip: String, name: Option<String>, state: State<'_, AppState>) -> CmdResult<()> {
    state.device_manager.block_guest(&ip, name.as_deref()).await;
    state.device_manager.joystick_bye(&ip, "blocked").await;
    Ok(())
}

#[tauri::command]
pub async fn start_walkie_talkie_guest_listener(state: State<'_, AppState>) -> CmdResult<serde_json::Value> {
    Ok(match state.device_manager.start_walkie_talkie_listener().await {
        Ok(port) => serde_json::json!({ "started": true, "port": port }),
        Err(error) => serde_json::json!({ "started": false, "error": error }),
    })
}

#[tauri::command]
pub async fn stop_walkie_talkie_guest_listener(state: State<'_, AppState>) -> CmdResult<()> {
    state.device_manager.stop_walkie_talkie_listener().await;
    Ok(())
}

#[tauri::command]
pub async fn kick_walkie_talkie_guest(conn_id: String, state: State<'_, AppState>) -> CmdResult<()> {
    state.device_manager.kick_walkie_guest(&conn_id).await;
    Ok(())
}

#[tauri::command]
pub async fn block_walkie_talkie_guest(conn_id: String, state: State<'_, AppState>) -> CmdResult<()> {
    let manager = &state.device_manager;
    // Waiting for confirmation: block through the pending answer. Already admitted: block its address.
    if !manager.features.guests.decide(&conn_id, crate::core::guest::Decision::Block)
        && let Some(ip) = manager.walkie_guest_ip(&conn_id) {
            manager.block_guest(&ip, None).await;
        }
    manager.kick_walkie_guest(&conn_id).await;
    Ok(())
}

// A paired member has no guest connection on the signalling server, so it is blocked by device id.
#[tauri::command]
pub async fn block_walkie_talkie_member(device_id: String, label: String, state: State<'_, AppState>) -> CmdResult<()> {
    state.device_manager.block_guest_device(&device_id, &label).await;
    Ok(())
}

#[tauri::command]
pub async fn send_walkie_talkie_guest_signal(conn_id: String, kind: String, body: serde_json::Value, state: State<'_, AppState>) -> CmdResult<()> {
    state.device_manager.walkie_guest_signal(&conn_id, &kind, body).await;
    Ok(())
}

#[tauri::command]
pub async fn join_walkie_talkie_guest(host: String, state: State<'_, AppState>) -> CmdResult<()> {
    state.device_manager.join_walkie_talkie_guest(&host).await
}

#[tauri::command]
pub async fn leave_walkie_talkie_guest(state: State<'_, AppState>) -> CmdResult<()> {
    state.device_manager.leave_walkie_talkie_guest().await;
    Ok(())
}

#[tauri::command]
pub async fn send_walkie_talkie_guest_message(kind: String, body: serde_json::Value, state: State<'_, AppState>) -> CmdResult<()> {
    state.device_manager.send_walkie_talkie_guest_message(&kind, body).await;
    Ok(())
}

// ---- file portal ----

#[tauri::command]
pub async fn join_input_guest(host: String, name: Option<String>, mode: Option<String>, state: State<'_, AppState>) -> CmdResult<()> {
    state.device_manager.join_input_guest(&host, name, mode.as_deref().unwrap_or("remotecontrol")).await
}

#[tauri::command]
pub async fn leave_input_guest(state: State<'_, AppState>) -> CmdResult<()> {
    state.device_manager.leave_input_guest().await;
    Ok(())
}

#[tauri::command]
pub async fn send_input_guest_packet(packet_type: String, body: serde_json::Value, state: State<'_, AppState>) -> CmdResult<()> {
    state.device_manager.send_input_guest_packet(packet_type, body).await;
    Ok(())
}

// ---- virtual webcam (a paired phone's camera exposed as a DirectShow camera) ----

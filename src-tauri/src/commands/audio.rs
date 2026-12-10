// Audio Relay and Remote Mic: hosting, listening and their output devices.

use super::*;

#[tauri::command]
pub async fn get_audio_sink_devices(state: State<'_, AppState>) -> CmdResult<Vec<serde_json::Value>> {
    Ok(state.device_manager.audio_sink_devices().await)
}

#[tauri::command]
pub async fn start_audio_sink(audio_device_id: Option<String>, state: State<'_, AppState>) -> CmdResult<serde_json::Value> {
    Ok(match state.device_manager.start_audio_sink(audio_device_id.filter(|id| !id.is_empty())).await {
        Ok(started) => started,
        Err(error) => serde_json::json!({ "started": false, "error": error }),
    })
}

#[tauri::command]
pub async fn switch_audio_sink_device(audio_device_id: Option<String>, state: State<'_, AppState>) -> CmdResult<()> {
    state.device_manager.switch_audio_sink_device(audio_device_id.filter(|id| !id.is_empty())).await
}

#[tauri::command]
pub async fn set_audio_sink_muted(muted: bool, state: State<'_, AppState>) -> CmdResult<()> {
    state.device_manager.set_audio_sink_muted(muted);
    Ok(())
}

#[tauri::command]
pub async fn kick_audio_sink_listener(conn_id: String, state: State<'_, AppState>) -> CmdResult<()> {
    state.device_manager.kick_audio_listener(Service::Sink, &conn_id).await;
    Ok(())
}

#[tauri::command]
pub async fn block_audio_sink_listener(conn_id: String, state: State<'_, AppState>) -> CmdResult<()> {
    state.device_manager.block_audio_listener(Service::Sink, &conn_id).await;
    Ok(())
}

guest_decision!(accept_audio_sink_guest, crate::core::guest::Decision::Accept);
guest_decision!(reject_audio_sink_guest, crate::core::guest::Decision::Reject);
guest_decision!(block_audio_sink_guest, crate::core::guest::Decision::Block);

#[tauri::command]
pub async fn get_audio_sink_listeners(state: State<'_, AppState>) -> CmdResult<Vec<serde_json::Value>> {
    Ok(state.device_manager.audio_sink_listeners())
}

#[tauri::command]
pub async fn get_audio_sink_status(state: State<'_, AppState>) -> CmdResult<serde_json::Value> {
    Ok(state.device_manager.audio_sink_status())
}

#[tauri::command]
pub async fn end_audio_sink(state: State<'_, AppState>) -> CmdResult<()> {
    state.device_manager.stop_audio_sink().await;
    Ok(())
}

#[tauri::command]
pub async fn join_audio_sink_guest(host: String, state: State<'_, AppState>) -> CmdResult<()> {
    state.device_manager.join_audio_session(Service::Sink, &host, None, host.clone()).await
}

#[tauri::command]
pub async fn join_audio_sink_paired(device_id: String, token: String, host_name: Option<String>, state: State<'_, AppState>) -> CmdResult<()> {
    let label = host_name.unwrap_or_else(|| device_id.clone());
    state.device_manager.join_audio_session_paired(Service::Sink, &device_id, token, label).await
}

#[tauri::command]
pub async fn leave_audio_sink(state: State<'_, AppState>) -> CmdResult<()> {
    state.device_manager.leave_audio_session(Service::Sink).await;
    Ok(())
}

#[tauri::command]
pub async fn start_remote_mic(state: State<'_, AppState>) -> CmdResult<serde_json::Value> {
    Ok(match state.device_manager.start_remote_mic().await {
        Ok(started) => started,
        Err(error) => serde_json::json!({ "started": false, "error": error }),
    })
}

#[tauri::command]
pub async fn end_remote_mic(state: State<'_, AppState>) -> CmdResult<()> {
    state.device_manager.stop_remote_mic().await;
    Ok(())
}

#[tauri::command]
pub async fn set_remote_mic_muted(muted: bool, state: State<'_, AppState>) -> CmdResult<()> {
    state.device_manager.set_remote_mic_muted(muted);
    Ok(())
}

#[tauri::command]
pub async fn kick_remote_mic_listener(conn_id: String, state: State<'_, AppState>) -> CmdResult<()> {
    state.device_manager.kick_audio_listener(Service::Mic, &conn_id).await;
    Ok(())
}

#[tauri::command]
pub async fn block_remote_mic_listener(conn_id: String, state: State<'_, AppState>) -> CmdResult<()> {
    state.device_manager.block_audio_listener(Service::Mic, &conn_id).await;
    Ok(())
}

#[tauri::command]
pub async fn get_remote_mic_listeners(state: State<'_, AppState>) -> CmdResult<Vec<serde_json::Value>> {
    Ok(state.device_manager.remote_mic_listeners())
}

guest_decision!(accept_remote_mic_guest, crate::core::guest::Decision::Accept);
guest_decision!(reject_remote_mic_guest, crate::core::guest::Decision::Reject);
guest_decision!(block_remote_mic_guest, crate::core::guest::Decision::Block);

#[tauri::command]
pub async fn join_remote_mic_guest(host: String, state: State<'_, AppState>) -> CmdResult<()> {
    state.device_manager.join_audio_session(Service::Mic, &host, None, host.clone()).await
}

#[tauri::command]
pub async fn join_remote_mic_paired(device_id: String, token: String, host_name: Option<String>, state: State<'_, AppState>) -> CmdResult<()> {
    let label = host_name.unwrap_or_else(|| device_id.clone());
    state.device_manager.join_audio_session_paired(Service::Mic, &device_id, token, label).await
}

#[tauri::command]
pub async fn leave_remote_mic(state: State<'_, AppState>) -> CmdResult<()> {
    state.device_manager.leave_audio_session(Service::Mic).await;
    Ok(())
}

#[tauri::command]
pub async fn get_remote_mic_status(state: State<'_, AppState>) -> CmdResult<serde_json::Value> {
    Ok(state.device_manager.remote_mic_status())
}

fn listen_service(service: &str) -> CmdResult<Service> {
    match service {
        "sink" => Ok(Service::Sink),
        "mic" => Ok(Service::Mic),
        other => Err(format!("unknown audio service {other}").into()),
    }
}

/// Playback endpoints for what this PC hears from a phone (audio sink listening, remote mic).
#[tauri::command]
pub async fn get_audio_output_devices(state: State<'_, AppState>) -> CmdResult<Vec<serde_json::Value>> {
    Ok(state.device_manager.audio_output_devices().await)
}

#[tauri::command]
pub async fn set_listen_output_device(service: String, device_id: Option<String>, state: State<'_, AppState>) -> CmdResult<()> {
    state.device_manager.set_listen_output_device(listen_service(&service)?, device_id);
    Ok(())
}

#[tauri::command]
pub async fn set_listen_volume(service: String, volume: f32, state: State<'_, AppState>) -> CmdResult<()> {
    state.device_manager.set_listen_volume(listen_service(&service)?, volume);
    Ok(())
}

// A session that started before this device connected is only found by asking for it.
async fn query_paired_peers(manager: &DeviceManager, packet_type: &str) {
    for id in manager.paired_peer_ids().await {
        let _ = manager.send_packet(&id, packet_type, serde_json::json!({})).await;
    }
}

#[tauri::command]
pub async fn query_audio_sink_sessions(state: State<'_, AppState>) -> CmdResult<()> {
    query_paired_peers(&state.device_manager, "link.audiosink.query").await;
    Ok(())
}

#[tauri::command]
pub async fn query_remote_mic_sessions(state: State<'_, AppState>) -> CmdResult<()> {
    query_paired_peers(&state.device_manager, "link.remotemic.query").await;
    Ok(())
}

/// This PC's outputs a copy of its sound can play on, with each one's delay and volume.
#[tauri::command]
pub async fn get_local_outputs(state: State<'_, AppState>) -> CmdResult<serde_json::Value> {
    Ok(state.device_manager.local_outputs().await)
}

#[tauri::command]
pub async fn set_local_output(device_id: String, on: bool, delay_ms: u32, volume: f32, state: State<'_, AppState>) -> CmdResult<()> {
    let prefs = crate::core::audio_sink::LocalOutputPrefs::clamped(delay_ms, volume);
    state.device_manager.set_local_output(&device_id, on, prefs).await
}

#[tauri::command]
pub async fn stop_local_outputs(state: State<'_, AppState>) -> CmdResult<()> {
    state.device_manager.stop_local_outputs().await;
    Ok(())
}

// ---- joining another device's input-guest server (remote control viewer) ----

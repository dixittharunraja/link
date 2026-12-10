// What the window may send to paired devices, and the speed test.

use super::*;

/// The packet types the UI has handlers for (prefixes end in "*"); only those reach it as 'peer-packet'.
#[tauri::command]
pub fn set_packet_subscriptions(types: Vec<String>, state: State<'_, AppState>) {
    state.device_manager.set_packet_subscriptions(types);
}

/// The packet types the UI sends to paired devices (utils/bridge.ts), as exact types and prefixes. A
/// script injected into the page gets no further: the protocol's own packets (identity, heartbeat,
/// pairing, the pool, the input token, file share and speed test) and anything else are refused, so the
/// page cannot, say, add a certificate to every device's pool.
const UI_PACKETS: &[&str] = &[
    "link.findmydevice.request",
    "link.location.request",
    "link.lock.request",
    "link.flashlight",
    "link.dnd",
    "link.systemvolume.request",
    "link.mpris.request",
    "link.runcommand.request",
    "link.notification.reply",
    "link.remoteinput.send",
    "link.remotecontrol.signal",
    "link.remotecontrol.input",
    "link.target.display",
    "link.presenter",
    "link.digitizer.session",
    "link.apps.request",
    "link.apps.launch",
];
const UI_PACKET_PREFIXES: &[&str] = &["link.walkietalkie."];

pub(crate) fn ui_may_send(packet_type: &str) -> bool {
    UI_PACKETS.contains(&packet_type)
        || UI_PACKET_PREFIXES.iter().any(|p| packet_type.strip_prefix(p).is_some_and(|rest| !rest.is_empty() && rest.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')))
}

fn check_ui_packet(packet_type: &str) -> CmdResult<()> {
    if ui_may_send(packet_type) {
        Ok(())
    } else {
        log::warn!("The UI tried to send a {packet_type} packet, which it never sends; refused");
        Err(LinkError::refused(format!("{packet_type} cannot be sent from the app window")))
    }
}

#[tauri::command]
pub async fn send_packet(
    device_id: String,
    packet_type: String,
    body: serde_json::Value,
    state: State<'_, AppState>,
) -> CmdResult<()> {
    check_ui_packet(&packet_type)?;
    state.device_manager.send_ui_packet(&device_id, &packet_type, body).await
}
#[tauri::command]
pub async fn run_speed_test(
    device_id: String,
    state: State<'_, AppState>,
) -> CmdResult<crate::core::speedtest::SpeedTestResult> {
    state.device_manager.run_speed_test(&device_id).await
}

#[tauri::command]
pub async fn broadcast_packet(packet_type: String, body: serde_json::Value, state: State<'_, AppState>) -> CmdResult<()> {
    check_ui_packet(&packet_type)?;
    state.device_manager.broadcast_to_paired(&packet_type, body).await;
    Ok(())
}

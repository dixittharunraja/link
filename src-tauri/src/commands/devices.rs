// This device and the others: identity, discovery, pairing, the trusted pool, connections, names.

use super::*;

#[tauri::command]
pub async fn get_identity(state: State<'_, AppState>) -> CmdResult<DeviceIdentity> {
    let mut id = state.identity.clone();
    id.device_name = state.device_manager.stores.device_name.read().await.clone();
    let (ip_address, ip_addresses) = crate::core::identity::get_local_ips();
    id.ip_address = ip_address;
    id.ip_addresses = ip_addresses;
    Ok(id)
}

/// The optional screens this platform has (the host's capability report); the UI shows only those.
#[tauri::command]
pub fn app_features(state: State<'_, AppState>) -> Vec<String> {
    state.device_manager.platform().ui_features.clone()
}

#[tauri::command]
pub async fn get_visibility(state: State<'_, AppState>) -> CmdResult<bool> {
    Ok(state.device_manager.stores.settings.lock().map_err(|e| e.to_string())?.get_bool("visibility", false))
}

#[tauri::command]
pub async fn set_visibility(enabled: bool, state: State<'_, AppState>) -> CmdResult<()> {
    state.discovery.set_visibility(enabled);
    state.device_manager.stores.settings.lock().map_err(|e| e.to_string())?.set_bool("visibility", enabled);
    Ok(())
}

#[tauri::command]
pub async fn get_discovered_devices(state: State<'_, AppState>) -> CmdResult<Vec<DiscoveredPeer>> {
    let peers_map = state.discovery.get_discovered_peers();
    let mut peers: Vec<DiscoveredPeer> = peers_map.read().await.values().cloned().collect();
    // Paired now, whatever it was when it was heard.
    let store = state.trust_store.read().await;
    for peer in &mut peers {
        peer.trusted = store.is_paired(&peer.device_id);
    }
    Ok(peers)
}

#[tauri::command]
pub async fn get_trusted_devices(state: State<'_, AppState>) -> CmdResult<Vec<TrustedDevice>> {
    let store = state.trust_store.read().await;
    Ok(store.list())
}

#[tauri::command]
pub async fn request_pairing(device_id: String, state: State<'_, AppState>) -> CmdResult<String> {
    state.device_manager.request_pairing(&device_id).await
}

#[tauri::command]
pub async fn request_pairing_by_ip(
    ip: String,
    fingerprint: Option<String>,
    token: Option<String>,
    state: State<'_, AppState>,
) -> CmdResult<Option<serde_json::Value>> {
    // A scanned QR brings the device's key fingerprint and a one-time token; a typed address brings neither.
    let scan = match (fingerprint, token) {
        (Some(fingerprint), Some(token)) => Some(crate::core::transport::ScanProof { fingerprint, token }),
        _ => None,
    };
    let verified = scan.is_some();
    let (pin, device_id) = state.device_manager.request_pairing_by_ip(&ip, scan).await?;
    Ok(Some(serde_json::json!({ "pin": pin, "deviceId": device_id, "verified": verified })))
}

/// Opens pairing for as long as the Add Device screen is up; returns what the QR carries.
#[tauri::command]
pub fn open_pairing_window(state: State<'_, AppState>) -> serde_json::Value {
    let token = state.device_manager.open_pairing_window();
    serde_json::json!({ "fingerprint": state.device_manager.fingerprint(), "token": token })
}

#[tauri::command]
pub fn refresh_pairing_token(state: State<'_, AppState>) -> Option<String> {
    state.device_manager.refresh_pairing_token()
}

#[tauri::command]
pub fn close_pairing_window(state: State<'_, AppState>) {
    state.device_manager.close_pairing_window();
}

#[tauri::command]
pub async fn accept_pairing(device_id: String, state: State<'_, AppState>) -> CmdResult<()> {
    state.device_manager.accept_pairing(&device_id).await
}

#[tauri::command]
pub async fn cancel_pairing(device_id: String, state: State<'_, AppState>) -> CmdResult<()> {
    state.device_manager.reject_pairing(&device_id).await
}

#[tauri::command]
pub async fn reject_pairing(device_id: String, state: State<'_, AppState>) -> CmdResult<()> {
    state.device_manager.reject_pairing(&device_id).await
}

#[tauri::command]
pub async fn unpair(device_id: String, state: State<'_, AppState>) -> CmdResult<()> {
    // The rest of the pool is told too, so the device is removed everywhere.
    let result = state.device_manager.unpair_from_pool(&device_id).await;
    // The display may stay awake only while a paired device is connected.
    state.device_manager.refresh_screensaver().await;
    result
}

/// A tool is showing its QR code: returns the fingerprint and one-time token it carries.
#[tauri::command]
pub fn open_guest_qr(port: u16, state: State<'_, AppState>) -> serde_json::Value {
    state.device_manager.open_guest_qr(port)
}

#[tauri::command]
pub fn refresh_guest_qr(port: u16, state: State<'_, AppState>) -> Option<String> {
    state.device_manager.features.guests.refresh_qr(port)
}

#[tauri::command]
pub fn close_guest_qr(port: u16, state: State<'_, AppState>) {
    state.device_manager.features.guests.close_qr(port);
}

/// A tool's QR code was scanned: the next connection to its addresses verifies the host with it.
#[tauri::command]
pub fn remember_guest_scan(addresses: String, fingerprint: String, token: String, state: State<'_, AppState>) {
    state.device_manager.features.guests.remember_scan(&addresses, &fingerprint, &token);
}

#[tauri::command]
pub async fn exit_pool(state: State<'_, AppState>) -> CmdResult<()> {
    state.device_manager.exit_pool().await;
    state.device_manager.refresh_screensaver().await;
    Ok(())
}

#[tauri::command]
pub async fn connect_to(host: String, state: State<'_, AppState>) -> CmdResult<()> {
    let (ip, port) = if host.contains(':') {
        let parts: Vec<&str> = host.split(':').collect();
        let port = parts.get(1).and_then(|p| p.parse::<u16>().ok()).unwrap_or(LINK_PORT);
        (parts[0], port)
    } else {
        (host.as_str(), LINK_PORT)
    };
    state.device_manager.connect_to(ip, port).await?;
    Ok(())
}

#[tauri::command]
pub async fn rename_device(new_name: String, state: State<'_, AppState>) -> CmdResult<String> {
    Ok(state.device_manager.rename_self(&new_name).await)
}

#[tauri::command]
pub async fn rename_trusted_device(device_id: String, new_name: String, state: State<'_, AppState>) -> CmdResult<bool> {
    state.device_manager.request_peer_rename(&device_id, &new_name).await?;
    Ok(true)
}

#[tauri::command]
pub async fn get_connected_devices(state: State<'_, AppState>) -> CmdResult<Vec<serde_json::Value>> {
    Ok(state.device_manager.connected_peers().await)
}

#[tauri::command]
pub async fn send_input_line(device_id: String, line: String, state: State<'_, AppState>) -> CmdResult<()> {
    state.device_manager.send_input_line(&device_id, &line).await
}

#[tauri::command]
pub async fn stop_ringing_local(state: State<'_, AppState>) -> CmdResult<()> {
    state.device_manager.stop_local_ringing().await;
    Ok(())
}

#[tauri::command]
pub async fn resync_devices(state: State<'_, AppState>) -> CmdResult<()> {
    state.device_manager.resync_all().await;
    Ok(())
}

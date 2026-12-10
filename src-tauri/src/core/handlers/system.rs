// Device-level packets: lock, ring, locate, names, state resync, and the capability list a peer sends.

use std::sync::Arc;
use std::time::Duration;

use serde::Deserialize;
use serde_json::{json, Value};

use super::{parse, truthy, Denied, Gate, Handler, Route};
use crate::core::packet::LinkPacket;
use crate::core::plugins::location;
use crate::core::transport::DeviceManager;

const RING_AUTO_STOP: Duration = Duration::from_secs(60);

pub(super) const ROUTES: &[Route] = &[
    // The token the peer issued for the UDP input lines this PC sends it.
    Route { packet_type: crate::core::input_relay::PACKET_TYPE_INPUT_TOKEN, gate: Gate::Paired, denied: Denied::Drop, handler: Handler::InputToken, to_ui: false },
    // "lock" is one of the simple controls with no switch (permissions.rs, UNGATED_KEYS).
    Route { packet_type: "link.lock.request", gate: Gate::Permission("lock"), denied: Denied::Drop, handler: Handler::Lock, to_ui: false },
    // Ringing a lost device is open to every paired device, like rename.
    Route { packet_type: "link.findmydevice.request", gate: Gate::Paired, denied: Denied::Drop, handler: Handler::FindMyDevice, to_ui: false },
    Route { packet_type: "link.location.request", gate: Gate::Permission("location"), denied: Denied::Reply(location_refused), handler: Handler::Location, to_ui: false },
    Route { packet_type: "link.rename.request", gate: Gate::Paired, denied: Denied::Drop, handler: Handler::RenameRequest, to_ui: false },
    Route { packet_type: "link.rename", gate: Gate::Paired, denied: Denied::Drop, handler: Handler::Rename, to_ui: false },
    // A peer's UI reloaded and wants the full state again; initial_sync sends only what is allowed.
    Route { packet_type: "link.resync.request", gate: Gate::Paired, denied: Denied::Drop, handler: Handler::Resync, to_ui: false },
    Route { packet_type: "link.audiosink.query", gate: Gate::Paired, denied: Denied::Drop, handler: Handler::AudioSinkQuery, to_ui: false },
    Route { packet_type: "link.remotemic.query", gate: Gate::Paired, denied: Denied::Drop, handler: Handler::RemoteMicQuery, to_ui: false },
    Route { packet_type: "link.capabilities", gate: Gate::Paired, denied: Denied::Drop, handler: Handler::Capabilities, to_ui: true },
];

fn location_refused(_: &Value) -> LinkPacket {
    LinkPacket::new("link.location", location::status_body("notAllowed"))
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct LockRequest {
    #[serde(deserialize_with = "truthy")]
    set_locked: bool,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct RingRequest {
    #[serde(deserialize_with = "truthy")]
    cancel: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct NameBody {
    device_name: String,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Capabilities {
    capabilities: Vec<String>,
}

pub(super) async fn on_lock(manager: &DeviceManager, device_id: &str, kind: &str, body: &Value) {
    let Some(request) = parse::<LockRequest>(kind, body) else { return };
    let reply = if request.set_locked {
        let ok = manager.effects().lock_screen(manager).await;
        let locked = manager.read_device(|d| d.locked()).await.unwrap_or(false);
        crate::core::host::lock_packet(ok || locked, Some(ok))
    } else {
        crate::core::host::lock_packet(manager.read_device(|d| d.locked()).await.unwrap_or(false), None)
    };
    let _ = manager.send_link_packet(device_id, reply).await;
}

pub(super) async fn on_find_my_device(manager: &Arc<DeviceManager>, device_id: &str, kind: &str, body: &Value) {
    let Some(request) = parse::<RingRequest>(kind, body) else { return };
    if request.cancel {
        manager.stop_ringing(device_id, false).await;
        return;
    }
    manager.plugin_state.lock().await.ringer = Some(device_id.to_string());
    manager.effects().ring(manager, true);
    manager.emit_event("find-my-device-triggered", json!({ "deviceId": device_id })).await;
    let (mgr, id) = (manager.clone(), device_id.to_string());
    tokio::spawn(async move {
        tokio::time::sleep(RING_AUTO_STOP).await;
        if mgr.plugin_state.lock().await.ringer.as_deref() == Some(id.as_str()) {
            mgr.stop_ringing(&id, true).await;
        }
    });
}

/// Locate: a quick answer from a recent remembered fix, then a fresh precise one, then "done".
pub(super) async fn on_location(manager: &Arc<DeviceManager>, device_id: &str) {
    let (host, id) = (manager.clone(), device_id.to_string());
    tokio::spawn(async move {
        let send = |body: Value| {
            let (host, id) = (host.clone(), id.clone());
            async move {
                let _ = host.send_link_packet(&id, LinkPacket::new("link.location", body)).await;
            }
        };
        match host.effects().locate(&host, Duration::from_secs(1800), Duration::from_secs(3), false).await {
            Err(e @ (location::Unavailable::NoPermission | location::Unavailable::Off)) => {
                send(location::status_body(e.status())).await;
                return;
            }
            Ok(fix) => send(fix).await,
            Err(_) => {}
        }
        let status = match host.effects().locate(&host, Duration::ZERO, Duration::from_secs(25), true).await {
            Ok(fix) => {
                send(fix).await;
                "done"
            }
            Err(e) => e.status(),
        };
        send(location::status_body(status)).await;
    });
}

/// A peer asking this device to rename itself: apply it, then announce the result to everyone.
pub(super) async fn on_rename_request(manager: &DeviceManager, kind: &str, body: &Value) {
    if let Some(NameBody { device_name }) = parse(kind, body) {
        manager.rename_self(&device_name).await;
    }
}

/// A peer announcing its own new name: keep the local alias for it in step.
pub(super) async fn on_rename(manager: &DeviceManager, device_id: &str, kind: &str, body: &Value) {
    let Some(NameBody { device_name }) = parse(kind, body) else { return };
    let Some(name) = crate::core::identity::received_device_name(&device_name) else { return };
    manager.stores.trust_store.write().await.rename(device_id, &name);
    manager.set_peer_name(device_id, &name).await;
    manager.emit_event("device-renamed", json!({ "deviceId": device_id, "newName": name })).await;
}

/// Notices when the peer grants or revokes this PC's file access to it, to mount or unmount its drive.
pub(super) async fn on_capabilities(manager: &Arc<DeviceManager>, device_id: &str, kind: &str, body: &Value) {
    let Some(Capabilities { capabilities }) = parse(kind, body) else { return };
    let has = capabilities.iter().any(|c| c == "fileaccess");
    let had = {
        let mut state = manager.plugin_state.lock().await;
        let previous = state.peer_capabilities.insert(device_id.to_string(), capabilities).unwrap_or_default();
        previous.iter().any(|c| c == "fileaccess")
    };
    if has != had {
        let (mgr, id) = (manager.clone(), device_id.to_string());
        tokio::spawn(async move { mgr.on_file_access_changed(&id, has).await });
    }
}

// System volume and media playback, steered by a paired device.

use std::sync::Arc;

use serde::Deserialize;
use serde_json::Value;

use super::{parse, Denied, Gate, Handler, Route};
use crate::core::transport::DeviceManager;

pub(super) const ROUTES: &[Route] = &[
    Route { packet_type: "link.systemvolume.request", gate: Gate::Permission("systemvolume"), denied: Denied::Drop, handler: Handler::Volume, to_ui: false },
    Route { packet_type: "link.mpris.request", gate: Gate::Permission("mpris"), denied: Denied::Drop, handler: Handler::Mpris, to_ui: false },
];

#[derive(Deserialize)]
struct VolumeRequest {
    name: Option<String>,
    volume: Option<f64>,
    muted: Option<bool>,
}

#[derive(Deserialize)]
struct MprisRequest {
    action: Option<String>,
    #[serde(default)]
    player: String,
}

pub(super) async fn on_volume(manager: &Arc<DeviceManager>, device_id: &str, kind: &str, body: &Value) {
    let Some(request) = parse::<VolumeRequest>(kind, body) else { return };
    let percent = request.volume.map(|p| p.round().clamp(0.0, 100.0) as u32);
    match request.name.filter(|_| percent.is_some() || request.muted.is_some()) {
        // Queued for apply_volume_requests (host.rs), which replies once a slider drag settles.
        Some(sink) => manager.queue_volume_request(sink, percent, request.muted).await,
        // No change asked for: the current state.
        None => {
            let sinks = manager.effects().volume_sinks(manager).await;
            let _ = manager.send_link_packet(device_id, crate::core::host::volume_packet(&sinks)).await;
        }
    }
}

pub(super) async fn on_mpris(manager: &Arc<DeviceManager>, kind: &str, body: &Value) {
    let Some(request) = parse::<MprisRequest>(kind, body) else { return };
    match request.action {
        Some(action) => {
            manager.media_control_sent().await;
            manager.effects().media_control(manager, request.player, action).await;
        }
        None => manager.broadcast_media().await,
    }
}

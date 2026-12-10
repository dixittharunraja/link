// Screen sharing signalling. One packet type carries both directions: a phone asking to view or extend
// this PC (a "request", which needs "remotecontrol"), the WebRTC answer and candidates for a session
// this PC streams, and the phone's own offers when this PC is the viewer (of the phone's screen, or
// of its camera for the virtual webcam). Only the request starts anything; the rest only feeds
// sessions that already exist, and whatever no session here claims goes to the UI.

use std::sync::Arc;

use serde_json::{json, Value};

use super::{Denied, Gate, Handler, Route};
use crate::core::packet::LinkPacket;
use crate::core::transport::DeviceManager;

const SIGNAL: &str = "link.remotecontrol.signal";

pub(super) const ROUTES: &[Route] = &[Route { packet_type: SIGNAL, gate: Gate::Paired, denied: Denied::Drop, handler: Handler::RemoteControlSignal, to_ui: false }];

/// A viewer asking for this screen.
pub(super) const REQUEST: Route = Route {
    packet_type: SIGNAL,
    gate: Gate::Permission("remotecontrol"),
    denied: Denied::Reply(denied),
    handler: Handler::ScreenShareRequest,
    // The handler says whether the UI sees it (see DeviceManager::on_screen_request).
    to_ui: false,
};

/// A viewer asking for this phone's camera: its own switch.
pub(super) const CAMERA_REQUEST: Route = Route { gate: Gate::Permission("camera"), ..REQUEST };

fn denied(_: &Value) -> LinkPacket {
    LinkPacket::new(SIGNAL, json!({ "type": "denied" }))
}

/// The request route for a signal that is a request.
pub(super) fn refine(route: Route, body: &Value) -> Route {
    if route.packet_type != SIGNAL || body.get("type").and_then(Value::as_str) != Some("request") {
        return route;
    }
    if body.get("source").and_then(Value::as_str) == Some("camera") { CAMERA_REQUEST } else { REQUEST }
}

/// Returns whether a session here took the signal; otherwise it is the UI's.
pub(super) async fn on_signal(manager: &Arc<DeviceManager>, device_id: &str, body: &Value) -> bool {
    match body.get("type").and_then(|v| v.as_str()) {
        // The phone offering its camera to the native virtual-webcam receiver.
        Some("webrtc_offer") => manager.forward_camera_signal(device_id, body).await,
        Some("webrtc_answer") | Some("webrtc_candidate") => {
            // A candidate may belong to either direction; each side ignores one that is not its own.
            let camera = manager.forward_camera_signal(device_id, body).await;
            manager.forward_rtc_signal(device_id, body).await || camera
        }
        Some("stop") => {
            // On a phone, while it streams to someone, only that viewer may end it. Another device's stop (a PC
            // this phone watches, ending its own stream) still reaches the UI, which tells the two apart.
            if !manager.hosting_another(device_id).await {
                manager.stop_screen_share(device_id).await;
                manager.clear_input_activity(device_id).await;
            }
            false
        }
        _ => false,
    }
}

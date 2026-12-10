// What a phone does when a paired device asks: the torch, Do Not Disturb, a notification's reply, the ringing
// call, and its apps. Each is behind its switch, checked before any of this runs.

use base64::Engine;
use serde::Deserialize;
use serde_json::{json, Value};

use super::{parse, truthy, Denied, Gate, Handler, Route};
use crate::core::packet::LinkPacket;
use crate::core::transport::DeviceManager;

pub(super) const ROUTES: &[Route] = &[
    // A command (isCommand) switches this device's torch or DND; without it, it is the other device's state, for the UI.
    Route { packet_type: "link.flashlight", gate: Gate::Permission("flashlight"), denied: Denied::Drop, handler: Handler::Flashlight, to_ui: false },
    Route { packet_type: "link.dnd", gate: Gate::Permission("dnd"), denied: Denied::Drop, handler: Handler::Dnd, to_ui: false },
    Route { packet_type: "link.notification.reply", gate: Gate::Permission("notification"), denied: Denied::Drop, handler: Handler::NotificationReply, to_ui: false },
    Route { packet_type: "link.telephony.request", gate: Gate::Permission("telephony"), denied: Denied::Drop, handler: Handler::CallAction, to_ui: false },
    Route { packet_type: "link.apps.request", gate: Gate::Permission("remoteinput"), denied: Denied::Drop, handler: Handler::Apps, to_ui: false },
    Route { packet_type: "link.apps.launch", gate: Gate::Permission("remoteinput"), denied: Denied::Drop, handler: Handler::Apps, to_ui: false },
];

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Switch {
    #[serde(default, deserialize_with = "truthy")]
    enabled: bool,
    #[serde(default, deserialize_with = "truthy")]
    is_command: bool,
}

/// Returns false for a state report, which the UI shows.
pub(super) async fn on_flashlight(manager: &DeviceManager, kind: &str, body: &Value) -> bool {
    let Some(Switch { enabled, is_command: true }) = parse(kind, body) else { return false };
    manager.read_device(move |d| Some(d.set_torch(enabled))).await;
    true
}

/// Returns false for a state report, which the UI shows. A command is answered with the state it left.
pub(super) async fn on_dnd(manager: &DeviceManager, device_id: &str, kind: &str, body: &Value) -> bool {
    let Some(Switch { enabled, is_command: true }) = parse(kind, body) else { return false };
    manager.read_device(move |d| Some(d.set_dnd(enabled))).await;
    if let Some(dnd) = manager.read_device(|d| d.dnd()).await {
        let _ = manager.send_link_packet(device_id, crate::core::device::dnd_packet(dnd)).await;
    }
    true
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Reply {
    request_reply_id: String,
    message: String,
}

pub(super) async fn on_notification_reply(manager: &DeviceManager, kind: &str, body: &Value) {
    let Some(Reply { request_reply_id, message }) = parse(kind, body) else { return };
    manager.read_device(move |d| Some(d.reply_notification(request_reply_id, message))).await;
}

#[derive(Deserialize)]
struct CallRequest {
    action: String,
}

pub(super) async fn on_call_action(manager: &DeviceManager, kind: &str, body: &Value) {
    let Some(CallRequest { action }) = parse(kind, body) else { return };
    let action = match action.as_str() {
        "decline" | "reject" => "reject",
        "mute" => "mute",
        "accept" => "accept",
        _ => return,
    };
    manager.read_device(move |d| Some(d.call_action(action.to_string()))).await;
}

#[derive(Deserialize)]
struct Launch {
    package: String,
}

pub(super) async fn on_apps(manager: &DeviceManager, device_id: &str, kind: &str, body: &Value) {
    if kind == "link.apps.launch" {
        let Some(Launch { package }) = parse(kind, body) else { return };
        manager.read_device(move |d| Some(d.launch_app(package))).await;
        return;
    }
    let apps = manager.read_device(|d| Some(d.apps())).await.unwrap_or_default();
    let list: Vec<Value> = apps
        .into_iter()
        .map(|app| {
            let mut entry = json!({ "package": app.package, "label": app.label });
            if let Some(icon) = app.icon_png {
                entry["icon"] = json!(base64::engine::general_purpose::STANDARD.encode(icon));
            }
            entry
        })
        .collect();
    let _ = manager.send_link_packet(device_id, LinkPacket::new("link.apps.list", json!({ "apps": list }))).await;
}

// What a paired phone shares for display: its notifications and its calls. The phone decides what it
// sends; this PC's "notification" and "telephony" switches decide whether it shows them (and whether
// a call may ring here and pause the media).

use std::sync::Arc;

use serde::Deserialize;
use serde_json::Value;

use super::{parse, truthy, Denied, Gate, Handler, Route};
use crate::core::transport::DeviceManager;

pub(super) const ROUTES: &[Route] = &[
    // Off: whatever a call started while it was on (the ringing, a pause) is still undone.
    Route { packet_type: "link.telephony", gate: Gate::Permission("telephony"), denied: Denied::Undo, handler: Handler::Telephony, to_ui: true },
    Route { packet_type: "link.notification", gate: Gate::Permission("notification"), denied: Denied::Drop, handler: Handler::Notification, to_ui: true },
];

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct CallEvent {
    event: String,
    #[serde(deserialize_with = "truthy")]
    is_cancel: bool,
    contact_name: Option<String>,
    phone_number: Option<String>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct Notification {
    #[serde(deserialize_with = "truthy")]
    is_cancel: bool,
    #[serde(deserialize_with = "truthy")]
    silent: bool,
    app_name: String,
    title: String,
    text: Option<String>,
    ticker: Option<String>,
    source_device_name: Option<String>,
}

/// Pauses whatever plays while a call rings or is answered, and resumes it afterwards. Only a call
/// that is allowed starts a pause; resuming one is always done.
async fn follow_call_with_media(manager: &Arc<DeviceManager>, call: &CallEvent, allowed: bool) {
    let starts = !call.is_cancel && matches!(call.event.as_str(), "ringing" | "talking");
    let any_playing = starts && allowed && manager.effects().media_sessions(manager).await.iter().any(|s| s.is_playing);
    let action = {
        let mut state = manager.plugin_state.lock().await;
        if starts {
            (any_playing && !state.paused_by_call).then(|| {
                state.paused_by_call = true;
                "Pause"
            })
        } else {
            std::mem::take(&mut state.paused_by_call).then_some("Play")
        }
    };
    if let Some(action) = action {
        manager.media_control_sent().await;
        manager.effects().media_control(manager, String::new(), action.to_string()).await;
    }
    if call.is_cancel || matches!(call.event.as_str(), "cancelled" | "talking") {
        manager.effects().ring(manager, false);
    }
}

/// The telephony switch is off: only the clean-up runs.
pub(super) async fn undo_call(manager: &Arc<DeviceManager>, _device_id: &str, body: &Value) {
    let call = parse::<CallEvent>("link.telephony", body).unwrap_or_default();
    follow_call_with_media(manager, &call, false).await;
}

pub(super) async fn on_telephony(manager: &Arc<DeviceManager>, _device_id: &str, kind: &str, body: &Value) {
    let Some(call) = parse::<CallEvent>(kind, body) else { return };
    follow_call_with_media(manager, &call, true).await;
    if call.is_cancel {
        return;
    }
    let number = call.phone_number.as_deref().filter(|n| !n.is_empty());
    let name = call.contact_name.as_deref().filter(|s| !s.is_empty()).or(number).unwrap_or("Unknown Caller").to_string();
    let text = match call.event.as_str() {
        "ringing" => {
            manager.effects().ring(manager, true);
            number.map(|n| format!("Ringing: {}", n)).unwrap_or_else(|| "Incoming Call".into())
        }
        "talking" => number.map(|n| format!("On call - {}", n)).unwrap_or_else(|| "On call".into()),
        "missedCall" => number.map(|n| format!("Missed call from: {}", n)).unwrap_or_else(|| "Missed Call".into()),
        _ => return,
    };
    manager.toast(&name, &text).await;
}

pub(super) async fn on_notification(manager: &DeviceManager, device_id: &str, kind: &str, body: &Value) {
    let Some(n) = parse::<Notification>(kind, body) else { return };
    if n.is_cancel || n.silent {
        return;
    }
    let app = n.app_name.trim();
    let title = n.title.trim();
    let text = n.text.or(n.ticker).unwrap_or_default();
    let text = text.trim();
    let peer = match n.source_device_name {
        Some(name) => name.trim().to_string(),
        None => manager.peer_name(device_id).await,
    };
    let toast_title = match (peer.is_empty(), app.is_empty()) {
        (false, false) => format!("{} • {}", peer, app),
        (false, true) => peer,
        (true, false) => app.to_string(),
        (true, true) => "Notification".to_string(),
    };
    let toast_body = match (title.is_empty(), text.is_empty()) {
        (false, false) => format!("{}\n{}", title, text),
        (false, true) => title.to_string(),
        _ => text.to_string(),
    };
    manager.toast(&toast_title, &toast_body).await;
}

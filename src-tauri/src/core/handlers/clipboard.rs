// Clipboard sync in: a paired device's copied text becomes this PC's clipboard. The same "clipboard"
// switch also decides whether this PC's copies go out to the device (host.rs, broadcast_permitted).

use serde::Deserialize;
use serde_json::{json, Value};

use super::{parse, Denied, Gate, Handler, Route};
use crate::core::plugins::clipboard;
use crate::core::transport::DeviceManager;

pub(super) const ROUTES: &[Route] = &[
    Route { packet_type: "link.clipboard", gate: Gate::Permission("clipboard"), denied: Denied::Drop, handler: Handler::Clipboard, to_ui: false },
    // Sent once per connection with the sender's current clipboard and when it was copied.
    Route { packet_type: "link.clipboard.connect", gate: Gate::Permission("clipboard"), denied: Denied::Drop, handler: Handler::Clipboard, to_ui: false },
];

#[derive(Deserialize)]
struct ClipboardBody {
    content: Option<String>,
    timestamp: Option<i64>,
}

pub(super) async fn on_clipboard(manager: &DeviceManager, device_id: &str, kind: &str, body: &Value) {
    let Some(ClipboardBody { content: Some(text), timestamp }) = parse(kind, body) else { return };
    // On connect, the peer's clipboard wins only if it is newer than this PC's.
    let fresh = kind == "link.clipboard" || timestamp.is_some_and(|t| t >= clipboard::snapshot().1);
    if fresh {
        manager.effects().set_clipboard(&text);
        manager.emit_event("clipboard-received", json!({ "deviceId": device_id })).await;
    }
}

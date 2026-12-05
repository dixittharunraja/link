// File access: a paired device asks where this PC's file server listens (core/fs_server.rs). The files
// themselves move over that server's own pinned TLS connections, which check "fileaccess" again on
// every request, so switching it off also stops a connection that is already open.

use std::sync::Arc;

use serde_json::{json, Value};

use super::{Denied, Gate, Handler, Route};
use crate::core::packet::LinkPacket;
use crate::core::transport::DeviceManager;

pub(super) const ROUTES: &[Route] = &[Route {
    packet_type: "link.fs.request",
    gate: Gate::Permission("fileaccess"),
    denied: Denied::Reply(refusal),
    handler: Handler::FsRequest,
    to_ui: false,
}];

fn refusal(body: &Value) -> LinkPacket {
    let request_id = body.get("requestId").cloned().unwrap_or(Value::Null);
    LinkPacket::new("link.fs.response", json!({ "requestId": request_id, "success": false, "error": "Permission denied: File access is disabled." }))
}

/// Spawned so binding the listener never holds up the packet reader.
pub(super) fn on_request(manager: &Arc<DeviceManager>, device_id: &str, body: &Value) {
    let (manager, device_id, request) = (manager.clone(), device_id.to_string(), body.clone());
    tokio::spawn(async move {
        let reply = crate::core::fs_server::handle_request(manager.clone(), device_id.clone(), request).await;
        let _ = manager.send_link_packet(&device_id, LinkPacket::new("link.fs.response", reply)).await;
    });
}

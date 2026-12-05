// Run command: a paired device taps one of the commands the user saved on this PC (each confirmed in a
// native dialog when it was saved, see commands/settings.rs set_command), or asks for the list.

use serde::Deserialize;
use serde_json::Value;

use super::{parse, truthy, Denied, Gate, Handler, Route};
use crate::core::transport::DeviceManager;

pub(super) const ROUTES: &[Route] = &[Route {
    packet_type: "link.runcommand.request",
    gate: Gate::Permission("runcommand"),
    denied: Denied::Drop,
    handler: Handler::RunCommand,
    to_ui: false,
}];

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RunCommandRequest {
    #[serde(default, deserialize_with = "truthy")]
    request_command_list: bool,
    key: Option<String>,
}

pub(super) async fn on_request(manager: &DeviceManager, device_id: &str, kind: &str, body: &Value) {
    let Some(request) = parse::<RunCommandRequest>(kind, body) else { return };
    if request.request_command_list {
        let _ = manager.send_link_packet(device_id, manager.command_list_packet()).await;
    } else if let Some(key) = request.key {
        manager.effects().run_command(manager, &key);
    }
}

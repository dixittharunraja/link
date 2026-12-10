// Packets a paired device sends this PC, routed by type to the feature module that handles them. Each
// module lists its routes together with the per-device permission they need, and `handle_host_packet`
// checks that permission in one place before any handler runs: a handler cannot forget it, and a new
// packet type that nobody routed here never reaches this PC's effects (it only goes to the UI).
//
// The protocol's own packets (identity, heartbeat, pairing, pool, share, speed test) are handled by the
// transport (core/transport/dispatch.rs) before anything reaches this table.

mod clipboard;
mod effects;
mod input;
mod media;
mod notifications;
mod phone;
mod remote_control;
#[cfg(desktop)]
mod runcommand;
mod system;

use std::sync::Arc;

use serde::{Deserialize, Deserializer};
use serde_json::Value;

use crate::core::packet::LinkPacket;
use crate::core::transport::DeviceManager;

pub(crate) use effects::{Effects, SystemEffects};
pub(crate) use input::{line_permissions, place_on_monitor, remote_control_lines};

/// What a packet type needs from the sender before it is acted on.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Gate {
    /// Any paired device: the transport only dispatches packets from paired, pinned connections.
    Paired,
    /// Only while this PC's switch for the key is on for the sending device.
    Permission(&'static str),
}

/// What a packet whose permission is off still gets.
#[derive(Clone, Copy)]
pub(crate) enum Denied {
    /// Nothing at all, and the UI does not see it either.
    Drop,
    /// A refusal sent back, so the other side can say why.
    Reply(fn(&Value) -> LinkPacket),
    /// Only the clean-up of what the feature started earlier, while it was allowed (a ringing call is
    /// stopped, media paused by a call resumes).
    Undo,
}

/// One packet type this PC acts on.
#[derive(Clone, Copy)]
pub(crate) struct Route {
    pub packet_type: &'static str,
    pub gate: Gate,
    pub denied: Denied,
    pub handler: Handler,
    /// The UI sees the packet too once it was handled (display-only packets, signalling it also uses).
    pub to_ui: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Handler {
    InputToken,
    Volume,
    Mpris,
    Lock,
    FindMyDevice,
    Location,
    Clipboard,
    #[cfg(desktop)]
    RunCommand,
    Touchpad,
    RemoteInput,
    DigitizerSession,
    Digitizer,
    Presenter,
    RemoteControlInput,
    ScreenShareRequest,
    RemoteControlSignal,
    RenameRequest,
    Rename,
    Resync,
    AudioSinkQuery,
    RemoteMicQuery,
    Capabilities,
    Telephony,
    Notification,
    Flashlight,
    Dnd,
    NotificationReply,
    CallAction,
    Apps,
}

const TABLES: &[&[Route]] = &[
    clipboard::ROUTES,
    input::ROUTES,
    media::ROUTES,
    notifications::ROUTES,
    phone::ROUTES,
    remote_control::ROUTES,
    #[cfg(desktop)]
    runcommand::ROUTES,
    system::ROUTES,
];

/// The route for a packet, if this PC acts on its type. A screen-share request travels in the same
/// packet type as the signalling that follows it, and only the request needs the permission.
pub(crate) fn route(packet_type: &str, body: &Value) -> Option<Route> {
    let found = TABLES.iter().flat_map(|t| t.iter()).find(|r| r.packet_type == packet_type).copied()?;
    Some(remote_control::refine(found, body))
}

/// Every route, for the tests that walk them all.
#[cfg(test)]
pub(crate) fn all_routes() -> Vec<Route> {
    TABLES.iter().flat_map(|t| t.iter()).copied().collect::<Vec<_>>()
        .into_iter()
        .chain([remote_control::REQUEST, remote_control::CAMERA_REQUEST])
        .collect()
}

/// A packet body read into its typed form. A body that does not fit is dropped with a debug line,
/// never half-applied.
pub(super) fn parse<'a, T: Deserialize<'a>>(packet_type: &str, body: &'a Value) -> Option<T> {
    match T::deserialize(body) {
        Ok(parsed) => Some(parsed),
        Err(e) => {
            log::debug!("Ignoring a malformed {packet_type}: {e}");
            None
        }
    }
}

/// A flag that older senders write as a boolean or as the string "true".
pub(super) fn truthy<'de, D: Deserializer<'de>>(d: D) -> Result<bool, D::Error> {
    Ok(match Value::deserialize(d)? {
        Value::Bool(b) => b,
        Value::String(s) => s == "true",
        _ => false,
    })
}

impl DeviceManager {
    pub(crate) fn effects(&self) -> &dyn Effects {
        self.effects.get().map_or(&SystemEffects as &dyn Effects, |e| e.as_ref())
    }

    /// Whether `device_id` may use the feature behind `gate` right now.
    pub(crate) fn passes(&self, device_id: &str, gate: Gate) -> bool {
        match gate {
            Gate::Paired => true,
            Gate::Permission(key) => self.allowed(device_id, key),
        }
    }

    /// Handles a plugin packet from a paired peer; returns whether it was consumed (anything not
    /// consumed is handed to the UI).
    pub(crate) async fn handle_host_packet(self: &Arc<Self>, device_id: &str, pkt: &LinkPacket) -> bool {
        let Some(route) = route(&pkt.packet_type, &pkt.body) else { return false };
        if !self.passes(device_id, route.gate) {
            match route.denied {
                Denied::Drop => {}
                Denied::Reply(refusal) => {
                    let _ = self.send_link_packet(device_id, refusal(&pkt.body)).await;
                }
                Denied::Undo => self.undo(route.handler, device_id, &pkt.body).await,
            }
            return true;
        }
        let consumed = self.run_handler(route.handler, device_id, pkt).await;
        consumed && !route.to_ui
    }

    async fn undo(self: &Arc<Self>, handler: Handler, device_id: &str, body: &Value) {
        if handler == Handler::Telephony {
            notifications::undo_call(self, device_id, body).await;
        }
    }

    /// Runs a handler whose gate has passed. Returns false when the packet turned out not to be this
    /// PC's to handle (signalling for a session this PC is the viewer of), so the UI gets it.
    async fn run_handler(self: &Arc<Self>, handler: Handler, device_id: &str, pkt: &LinkPacket) -> bool {
        let body = &pkt.body;
        let kind = pkt.packet_type.as_str();
        match handler {
            Handler::InputToken => self.store_peer_input_token(device_id, body).await,
            Handler::Volume => media::on_volume(self, device_id, kind, body).await,
            Handler::Mpris => media::on_mpris(self, kind, body).await,
            Handler::Lock => system::on_lock(self, device_id, kind, body).await,
            Handler::FindMyDevice => system::on_find_my_device(self, device_id, kind, body).await,
            Handler::Location => system::on_location(self, device_id).await,
            Handler::Clipboard => clipboard::on_clipboard(self, device_id, kind, body).await,
            #[cfg(desktop)]
            Handler::RunCommand => runcommand::on_request(self, device_id, kind, body).await,
            Handler::Touchpad => input::on_touchpad(self, device_id, kind, body).await,
            Handler::RemoteInput => input::on_remote_input(self, device_id, body).await,
            Handler::DigitizerSession => input::on_digitizer_session(self, device_id, kind, body).await,
            Handler::Digitizer => input::on_digitizer(self, device_id, kind, body).await,
            Handler::Presenter => input::on_presenter(self, device_id, kind, body).await,
            Handler::RemoteControlInput => input::on_remote_control_input(self, device_id, body).await,
            Handler::ScreenShareRequest => return self.on_screen_request(device_id, body).await,
            Handler::RemoteControlSignal => return remote_control::on_signal(self, device_id, body).await,
            Handler::RenameRequest => system::on_rename_request(self, kind, body).await,
            Handler::Rename => system::on_rename(self, device_id, kind, body).await,
            Handler::Resync => self.initial_sync(device_id).await,
            Handler::AudioSinkQuery => self.answer_audio_sink_query(device_id).await,
            Handler::RemoteMicQuery => self.answer_remote_mic_query(device_id).await,
            Handler::Capabilities => system::on_capabilities(self, device_id, kind, body).await,
            Handler::Telephony => notifications::on_telephony(self, device_id, kind, body).await,
            Handler::Notification => notifications::on_notification(self, device_id, kind, body).await,
            Handler::Flashlight => return phone::on_flashlight(self, kind, body).await,
            Handler::Dnd => return phone::on_dnd(self, device_id, kind, body).await,
            Handler::NotificationReply => phone::on_notification_reply(self, kind, body).await,
            Handler::CallAction => phone::on_call_action(self, kind, body).await,
            Handler::Apps => phone::on_apps(self, device_id, kind, body).await,
        }
        true
    }
}

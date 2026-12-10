// This device as a game controller for another (the joystick tool's phone side): it joins the host's
// joystick server over a TLS WebSocket (the host's user confirms the PIN unless the two are paired), is handed
// a pad and a token, then streams its sticks and buttons as sealed "js ..." lines to the host's input relay
// (core/joystick.rs is the host). The host's pings say it is alive; its rumble vibrates this device.

use std::sync::{Arc, Mutex};

use futures_util::StreamExt;
use serde_json::{json, Value};
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::Message;

use crate::core::guest::{connect_guest_client, send_json};
use crate::core::transport::DeviceManager;
use crate::error::LinkError;

/// The port a PC hosts controllers on (core/joystick.rs).
pub const JOYSTICK_PORT: u16 = crate::core::transport::LINK_PORT + 9;

/// A pad on a host keeps vibrating until the host says stop (both motors at zero).
const RUMBLE_MS: u32 = 60_000;

/// The session with the host this device controls.
struct Session {
    // The host's input relay, where the controller's state goes.
    relay: std::net::SocketAddr,
    /// Handed over on admission; no state is sent before it.
    token: Option<String>,
    leave: mpsc::Sender<()>,
}

#[derive(Default)]
pub struct JoystickClient(Mutex<Option<Session>>);

/// One controller state as the joystick protocol's line: sticks -1000..1000, triggers 0..255, button bits,
/// then, only when some buttons are set to turbo, their bits and the presses a second. A host that predates
/// turbo reads the first seven values and simply holds those buttons down.
#[allow(clippy::too_many_arguments, reason = "the protocol's values, in line order")]
pub fn state_line(lx: i32, ly: i32, rx: i32, ry: i32, lt: i32, rt: i32, buttons: i32, turbo: i32, rate: i32) -> String {
    if turbo == 0 {
        format!("js {lx} {ly} {rx} {ry} {lt} {rt} {buttons}")
    } else {
        format!("js {lx} {ly} {rx} {ry} {lt} {rt} {buttons} {turbo} {rate}")
    }
}

impl DeviceManager {
    fn joystick_client(&self) -> &JoystickClient {
        &self.features.joystick_client
    }

    /// Joins the joystick server of `host` (a paired device's id, or an address) as a controller named `name`.
    /// A paired device is reached at its address on the LAN, or through the internet tunnel.
    pub async fn join_joystick(self: &Arc<Self>, host: &str, name: &str) -> Result<(), LinkError> {
        use crate::core::internet::Service;
        if self.stores.trust_store.read().await.get(host).is_some() {
            let not_connected = || LinkError::from(format!("Device {} is not connected", host));
            let server = self.endpoint(host, Service::Joystick).await.ok_or_else(not_connected)?;
            let relay = self.endpoint(host, Service::InputRelay).await.ok_or_else(not_connected)?;
            return self.join_joystick_to(&server.ip().to_string(), server.port(), Some((relay, host)), name).await;
        }
        self.join_joystick_at(host, JOYSTICK_PORT, name).await
    }

    pub(crate) async fn join_joystick_at(self: &Arc<Self>, host: &str, port: u16, name: &str) -> Result<(), LinkError> {
        self.join_joystick_to(host, port, None, name).await
    }

    /// Joins the server at `host`:`port`. A paired host (`paired`: its input relay and device id) must present its
    /// pinned certificate, and state goes to that relay; a guest's goes to the input relay at the server's address.
    async fn join_joystick_to(self: &Arc<Self>, host: &str, port: u16, paired: Option<(std::net::SocketAddr, &str)>, name: &str) -> Result<(), LinkError> {
        self.leave_joystick().await;
        let (mut ws, server_cert) = match connect_guest_client(self, host, port).await {
            Ok(connected) => connected,
            Err(e) => {
                self.emit_event("joystick-hello-ack", json!({ "ok": false, "error": e.message })).await;
                return Ok(());
            }
        };
        if let Some((_, device_id)) = paired
            && !self.is_pinned_cert(device_id, &server_cert).await
        {
            self.emit_event("joystick-hello-ack", json!({ "ok": false, "error": "That is not the paired device. Connection stopped." })).await;
            return Ok(());
        }
        let Ok(peer) = ws.get_ref().get_ref().0.peer_addr() else { return Err("The connection closed immediately".into()) };
        let relay = paired.map(|(relay, _)| relay);
        self.emit_event("joystick-pin-required", json!({ "pin": self.client_pin(&ws, &server_cert) })).await;
        send_json(&mut ws, json!({ "type": "join-guest", "deviceName": name })).await;

        let (leave, mut left) = mpsc::channel(1);
        // A session ending late (a join replaced it) must not clear the newer one: it clears only its own.
        let mine = leave.downgrade();
        if let Ok(mut session) = self.joystick_client().0.lock() {
            let relay = relay.unwrap_or_else(|| std::net::SocketAddr::new(peer.ip(), crate::core::input_relay::INPUT_RELAY_PORT));
            *session = Some(Session { relay, token: None, leave });
        }
        let manager = self.clone();
        tokio::spawn(async move {
            let reason = loop {
                tokio::select! {
                    incoming = ws.next() => match incoming {
                        Some(Ok(Message::Text(text))) => {
                            let Ok(msg) = serde_json::from_str::<Value>(text.as_str()) else { continue };
                            manager.on_joystick_message(&msg).await;
                        }
                        Some(Ok(Message::Close(frame))) => break frame.map(|f| f.reason.to_string()).filter(|r| !r.is_empty()).unwrap_or_else(|| "disconnected".into()),
                        None | Some(Err(_)) => break "connection lost".to_string(),
                        _ => {}
                    },
                    _ = left.recv() => {
                        let _ = ws.close(None).await;
                        return;
                    }
                }
            };
            if !manager.end_joystick_session(&mine) {
                return;
            }
            manager.emit_event("joystick-forced-disconnect", json!({ "reason": reason })).await;
        });
        Ok(())
    }

    async fn on_joystick_message(&self, msg: &Value) {
        match msg["type"].as_str() {
            Some("admitted") => {
                let token = msg["inputToken"].as_str().map(str::to_string);
                if let Ok(mut session) = self.joystick_client().0.lock()
                    && let Some(session) = session.as_mut() {
                        session.token = token;
                    }
                self.emit_event("joystick-hello-ack", json!({ "ok": true, "padIndex": msg["padIndex"] })).await;
            }
            Some("rumble") => {
                let level = |k: &str| msg[k].as_u64().unwrap_or(0).min(255) as u8;
                let amplitude = level("large").max(level("small"));
                self.vibrate(amplitude, if amplitude == 0 { 0 } else { RUMBLE_MS });
            }
            Some("ping") => self.emit_event("joystick-ping", Value::Null).await,
            _ => {}
        }
    }

    /// Vibrates this device (a host's rumble, or the joystick screen's own feedback); 0 stops it.
    pub fn vibrate(&self, amplitude: u8, duration_ms: u32) {
        let controls = self.platform().controls.clone();
        crate::core::platform::guarded(|| controls.vibrate(amplitude, duration_ms));
    }

    /// Ends the session `mine` opened; false (and nothing changes) when a newer one replaced it.
    fn end_joystick_session(&self, mine: &mpsc::WeakSender<()>) -> bool {
        let Ok(mut session) = self.joystick_client().0.lock() else { return false };
        // Left on purpose (leave_joystick took it): it is over all the same.
        let ours = session.as_ref().is_none_or(|s| mine.upgrade().is_some_and(|m| m.same_channel(&s.leave)));
        if !ours {
            return false;
        }
        *session = None;
        drop(session);
        self.vibrate(0, 0);
        true
    }

    /// Leaves the host, if joined; its pad is unplugged.
    pub async fn leave_joystick(&self) {
        let leave = self.joystick_client().0.lock().ok().and_then(|mut s| s.take()).map(|s| s.leave);
        if let Some(leave) = leave {
            let _ = leave.send(()).await;
            self.vibrate(0, 0);
        }
    }

    /// The token the host admitted this controller with, once it has.
    pub(crate) fn joystick_client_token(&self) -> Option<String> {
        self.joystick_client().0.lock().ok()?.as_ref()?.token.clone()
    }

    /// Sends one controller state to the host (about 60 a second while the joystick screen is open).
    #[allow(clippy::too_many_arguments, reason = "the protocol's values, as the screen sends them")]
    pub async fn send_joystick_state(&self, lx: i32, ly: i32, rx: i32, ry: i32, lt: i32, rt: i32, buttons: i32, turbo: i32, rate: i32) -> Result<(), LinkError> {
        self.send_joystick_line(&state_line(lx, ly, rx, ry, lt, rt, buttons, turbo, rate)).await
    }

    /// Sends one sealed "js ..." line to the host's input relay.
    pub(crate) async fn send_joystick_line(&self, line: &str) -> Result<(), LinkError> {
        let (relay, token) = {
            let session = self.joystick_client().0.lock().map_err(|_| LinkError::from("The controller session is unavailable".to_string()))?;
            let session = session.as_ref().ok_or_else(|| LinkError::from("Not connected to a host".to_string()))?;
            let token = session.token.clone().ok_or_else(|| LinkError::from("The host has not let this controller in yet".to_string()))?;
            (session.relay, token)
        };
        self.send_sealed_to(relay, &token, line).await
    }
}

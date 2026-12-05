use crate::error::LinkError;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use futures_util::StreamExt;
use serde_json::{json, Value};
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::Message;

use crate::core::plugins::gamepad::{self, Command, Gamepads, Rumble, Unavailable, MAX_PADS};
use crate::core::guest::{close_with, send_json, Decision, GuestSocket, CLOSE_MALFORMED, CLOSE_REJECTED, CLOSE_UNKNOWN_JOIN};
use crate::core::transport::DeviceManager;

// A phone as a game controller: the phone joins over a TLS WebSocket (PIN confirmed unless it is
// paired), then streams stick/button state as UDP "js ..." lines to the input relay, sealed with
// the token it was handed on admission (core/input_crypto.rs). Each
// controller gets one of four virtual Xbox pads, created through the ViGEm driver. Rumble from
// games travels back to the phone, and a controller that goes quiet is unplugged.

pub const JOYSTICK_PORT: u16 = crate::core::transport::LINK_PORT + 9;
const SWEEP_INTERVAL: Duration = Duration::from_secs(3);
const LIVENESS_TIMEOUT: Duration = Duration::from_secs(8);
const PING_INTERVAL: Duration = Duration::from_secs(1);

enum ToGuest {
    Ping,
    Rumble { large: u8, small: u8 },
    Kick(String),
}

struct Controller {
    slot: usize,
    name: String,
    token: String,
    // The paired device this controller is, if it is one: its "joystick" switch then applies.
    device_id: Option<String>,
    last_seen: Instant,
    tx: mpsc::Sender<ToGuest>,
}

#[derive(Default)]
struct Driver {
    status: String,
    error: Option<String>,
}

#[derive(Default)]
pub struct Joystick {
    controllers: Mutex<HashMap<String, Controller>>,
    driver: tokio::sync::Mutex<Driver>,
    /// The driver's command queue once it is connected; it stays for as long as the app runs. Kept
    /// apart from `driver` so controller reports (about 60 a second per phone) reach it without
    /// taking that lock.
    pads: OnceLock<Gamepads>,
    /// Wakes the ping loop when a controller joins (start_joystick_timers).
    joined: tokio::sync::Notify,
}

impl DeviceManager {
    /// Connects to the virtual-controller driver if not already; false when it is missing or unusable.
    async fn start_joystick_driver(self: &Arc<Self>) -> bool {
        // Held across the connect, so two joiners at once don't start two driver threads.
        let mut driver = self.features.joystick.driver.lock().await;
        if self.features.joystick.pads.get().is_some() {
            return true;
        }
        let (rumble_tx, mut rumble_rx) = mpsc::unbounded_channel();
        let outcome = gamepad::start(rumble_tx).await;
        let (status, error) = match &outcome {
            Ok(_) => ("ready", None),
            Err(Unavailable::NotInstalled) => ("missing", Some("driver_not_found".to_string())),
            Err(Unavailable::Other(reason)) => {
                log::warn!("Virtual controller driver unavailable: {}", reason);
                ("error", Some(reason.clone()))
            }
        };
        driver.status = status.to_string();
        driver.error = error.clone();
        let started = outcome.map(|pads| drop(self.features.joystick.pads.set(pads))).is_ok();
        drop(driver);
        self.emit_event("joystick-driver-status", json!({ "status": status, "error": error })).await;
        if started {
            let manager = self.clone();
            tokio::spawn(async move {
                while let Some(rumble) = rumble_rx.recv().await {
                    manager.joystick_rumble(rumble).await;
                }
            });
        }
        started
    }

    async fn joystick_rumble(&self, rumble: Rumble) {
        let tx = self.features.joystick.controllers.lock().ok().and_then(|c| c.values().find(|c| c.slot == rumble.slot).map(|c| c.tx.clone()));
        if let Some(tx) = tx {
            let _ = tx.send(ToGuest::Rumble { large: rumble.large, small: rumble.small }).await;
        }
    }

    async fn joystick_command(&self, command: Command) {
        self.send_pad_command(command);
    }

    /// Hands a command to the virtual pads' thread, if the driver is running.
    pub(crate) fn send_pad_command(&self, command: Command) {
        if let Some(pads) = self.features.joystick.pads.get() {
            pads.send(command);
        }
    }

    /// Plugs a controller in on the first free virtual pad.
    async fn joystick_hello(self: &Arc<Self>, ip: &str, name: &str, token: &str, device_id: Option<String>, tx: mpsc::Sender<ToGuest>) -> Result<usize, LinkError> {
        if self.is_blocked(ip) {
            return Err("blocked".into());
        }
        if !self.start_joystick_driver().await {
            return Err("helper_not_ready".into());
        }
        let slot = {
            let mut controllers = self.features.joystick.controllers.lock().map_err(LinkError::other)?;
            if let Some(existing) = controllers.get_mut(ip) {
                existing.name = name.to_string();
                existing.token = token.to_string();
                existing.last_seen = Instant::now();
                existing.tx = tx;
                existing.device_id = device_id;
                self.net.input_relay.input_tokens_changed();
                return Ok(existing.slot);
            }
            let slot = (0..MAX_PADS).find(|s| controllers.values().all(|c| c.slot != *s)).ok_or("slots_full")?;
            controllers.insert(ip.to_string(), Controller { slot, name: name.to_string(), token: token.to_string(), device_id, last_seen: Instant::now(), tx });
            slot
        };
        self.net.input_relay.input_tokens_changed();
        self.features.joystick.joined.notify_one();
        log::info!("Joystick controller {} ({}) joined as pad {}", name, ip, slot);
        self.joystick_command(Command::Plug(slot)).await;
        self.emit_event("joystick-roster-changed", Value::Null).await;
        Ok(slot)
    }

    pub async fn joystick_bye(&self, ip: &str, reason: &str) {
        let removed = self.features.joystick.controllers.lock().ok().and_then(|mut c| c.remove(ip));
        let Some(controller) = removed else { return };
        log::info!("Joystick controller {} ({}) left pad {}: {}", controller.name, ip, controller.slot, reason);
        self.joystick_command(Command::Unplug(controller.slot)).await;
        if reason != "left" {
            let _ = controller.tx.send(ToGuest::Kick(reason.to_string())).await;
        }
        self.emit_event("joystick-roster-changed", Value::Null).await;
    }

    /// Unplugs a paired device's controller (its "joystick" switch went off).
    pub(crate) async fn kick_paired_joystick(&self, device_id: &str) {
        let ips: Vec<String> = self
            .features.joystick
            .controllers
            .lock()
            .map(|c| c.iter().filter(|(_, c)| c.device_id.as_deref() == Some(device_id)).map(|(ip, _)| ip.clone()).collect())
            .unwrap_or_default();
        for ip in ips {
            self.joystick_bye(&ip, "permission switched off").await;
        }
    }

    /// For tests: a controller joined at `ip`, as a paired device when `device_id` is given.
    #[cfg(test)]
    pub(crate) fn join_test_controller(&self, ip: &str, token: &str, device_id: Option<&str>) {
        let (tx, _) = mpsc::channel(1);
        let controller = Controller { slot: 0, name: "Test pad".into(), token: token.to_string(), device_id: device_id.map(str::to_string), last_seen: Instant::now(), tx };
        if let Ok(mut controllers) = self.features.joystick.controllers.lock() {
            controllers.insert(ip.to_string(), controller);
        }
    }

    /// The tokens of the joined controllers, for the input relay's key table.
    pub(crate) fn joystick_tokens(&self) -> Vec<String> {
        self.features.joystick.controllers.lock().map(|c| c.values().map(|c| c.token.clone()).collect()).unwrap_or_default()
    }

    /// A "js ..." line from the UDP relay; only acts for a joined controller at this address that
    /// sent the token it was admitted with, and for a paired device only while its "joystick" switch is on.
    pub(crate) async fn joystick_state(&self, ip: &str, token: &str, line: &str) {
        if self.is_blocked(ip) {
            return;
        }
        let found = self.features.joystick.controllers.lock().ok().and_then(|mut c| {
            c.get_mut(ip).filter(|controller| controller.token == token).map(|controller| {
                controller.last_seen = Instant::now();
                (controller.slot, controller.device_id.clone())
            })
        });
        let Some((slot, device_id)) = found else { return };
        if device_id.is_some_and(|id| !self.allowed(&id, "joystick")) {
            return;
        }
        // "lx ly rx ry lt rt buttons", read straight into place.
        let mut values = [0i32; 7];
        let mut count = 0;
        for (place, value) in values.iter_mut().zip(line.split_whitespace().filter_map(|part| part.parse().ok())) {
            *place = value;
            count += 1;
        }
        if let (7, [lx, ly, rx, ry, lt, rt, buttons]) = (count, values) {
            self.effects().gamepad(self, Command::Report { slot, lx, ly, rx, ry, lt, rt, buttons });
        }
    }

    pub async fn joystick_status(&self) -> Value {
        let (status, error) = {
            let driver = self.features.joystick.driver.lock().await;
            (if driver.status.is_empty() { "unknown".to_string() } else { driver.status.clone() }, driver.error.clone())
        };
        let controllers: Vec<Value> = self
            .features.joystick
            .controllers
            .lock()
            .map(|c| c.iter().map(|(ip, c)| json!({ "ip": ip, "name": c.name, "padIndex": c.slot })).collect())
            .unwrap_or_default();
        json!({ "driverStatus": status, "driverError": error, "connectedControllers": controllers })
    }

    /// "Verify installation": actively probes the driver rather than reading a cache.
    pub async fn check_joystick_driver(self: &Arc<Self>) -> Value {
        self.start_joystick_driver().await;
        let status = self.joystick_status().await;
        json!({ "driverStatus": status["driverStatus"], "driverError": status["driverError"] })
    }

    /// Pings every controller each second, and unplugs any that has gone silent. Runs only while a
    /// controller is joined; with none it waits for one (joystick_hello wakes it) and costs nothing.
    pub fn start_joystick_timers(self: &Arc<Self>) {
        let manager = self.clone();
        tauri::async_runtime::spawn(async move {
            let mut last_sweep = std::time::Instant::now();
            loop {
                let empty = manager.features.joystick.controllers.lock().map(|c| c.is_empty()).unwrap_or(true);
                if empty {
                    manager.features.joystick.joined.notified().await;
                    continue;
                }
                tokio::time::sleep(PING_INTERVAL).await;
                let senders: Vec<mpsc::Sender<ToGuest>> = manager.features.joystick.controllers.lock().map(|c| c.values().map(|c| c.tx.clone()).collect()).unwrap_or_default();
                for tx in senders {
                    let _ = tx.send(ToGuest::Ping).await;
                }
                if last_sweep.elapsed() >= SWEEP_INTERVAL {
                    last_sweep = std::time::Instant::now();
                    let stale: Vec<String> = manager
                        .features.joystick
                        .controllers
                        .lock()
                        .map(|c| c.iter().filter(|(_, c)| c.last_seen.elapsed() > LIVENESS_TIMEOUT).map(|(ip, _)| ip.clone()).collect())
                        .unwrap_or_default();
                    for ip in stale {
                        manager.joystick_bye(&ip, "timeout").await;
                    }
                }
            }
        });
    }

    pub async fn start_joystick_server(self: &Arc<Self>) -> Result<(), LinkError> {
        self.start_joystick_timers();
        self.serve_guests(JOYSTICK_PORT, "Joystick server", joystick_connection).await.map(|_| ())
    }
}

async fn joystick_connection(manager: Arc<DeviceManager>, mut guest: GuestSocket) {
    let mut first = None;
    while let Some(Ok(message)) = guest.ws.next().await {
        match message {
            Message::Text(text) => {
                first = serde_json::from_str::<Value>(text.as_str()).ok();
                break;
            }
            Message::Close(_) => return,
            _ => {}
        }
    }
    let Some(first) = first else {
        return close_with(&mut guest.ws, CLOSE_MALFORMED, "malformed first message").await;
    };
    if first["type"].as_str() != Some("join-guest") {
        return close_with(&mut guest.ws, CLOSE_UNKNOWN_JOIN, "unknown join type").await;
    }
    // A paired device joins without the PIN, but only while its "joystick" switch is on.
    let paired = manager.paired_device_for_cert(&guest.peer_cert).await;
    let device_id = paired.as_ref().map(|(id, _)| id.clone());
    if device_id.as_deref().is_some_and(|id| !manager.allowed(id, "joystick")) {
        return close_with(&mut guest.ws, CLOSE_REJECTED, "not allowed: this permission is off on the PC").await;
    }
    let name = paired.map(|(_, name)| name).or_else(|| first["deviceName"].as_str().map(str::to_string)).unwrap_or_else(|| "Controller".into());

    if device_id.is_none() {
        let conn_id = uuid::Uuid::new_v4().to_string();
        if manager.confirm_guest(&mut guest, &conn_id, Some(name.clone()), "joystick-guest-pin-pending", vec![]).await != Decision::Accept {
            return;
        }
    }

    let (tx, mut rx) = mpsc::channel::<ToGuest>(32);
    let token = crate::core::input_relay::new_input_token();
    let slot = match manager.joystick_hello(&guest.remote_ip, &name, &token, device_id, tx).await {
        Ok(slot) => slot,
        Err(error) => return close_with(&mut guest.ws, 4008, &error.message).await,
    };
    send_json(&mut guest.ws, json!({ "type": "admitted", "padIndex": slot, "inputToken": token })).await;

    loop {
        tokio::select! {
            incoming = guest.ws.next() => match incoming {
                None | Some(Err(_)) | Some(Ok(Message::Close(_))) => break,
                _ => {}
            },
            outgoing = rx.recv() => match outgoing {
                Some(ToGuest::Ping) => { send_json(&mut guest.ws, json!({ "type": "ping" })).await; }
                Some(ToGuest::Rumble { large, small }) => { send_json(&mut guest.ws, json!({ "type": "rumble", "large": large, "small": small })).await; }
                Some(ToGuest::Kick(reason)) => { close_with(&mut guest.ws, 1000, &reason).await; break; }
                None => break,
            }
        }
    }
    manager.joystick_bye(&guest.remote_ip, "left").await;
}

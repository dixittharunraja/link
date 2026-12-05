use crate::error::LinkError;
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};
use tauri::Emitter;

use crate::core::packet::LinkPacket;
use crate::core::{camera_rx, openh264_lib, rtc_share};
use crate::core::permissions::PermissionStore;
use crate::core::plugins::media::{self, Session};
use crate::core::plugins::power::{self, Battery};
use crate::core::plugins::volume::{self, Sink};
use crate::core::plugins::{clipboard, location, screensaver};
use crate::core::sysevents;
use crate::core::transport::DeviceManager;

// The rest of DeviceManager's hosting, by area: what this PC streams (screens.rs) and the system state it
// watches and pushes to peers (watchers.rs).
mod screens;
mod watchers;

// State this desktop keeps for the plugins it hosts for paired devices, and what it pushes to them:
// state changes (each only to the peers allowed to see it) and which features each peer may use.
// The packets peers send are handled in core/handlers/, which checks each one's permission before
// anything runs.

// A player reports its new state through a media event a moment after a control is applied, and that
// event's state is what the peers get. A control the player ignores raises no event, so the state is
// sent anyway after this long (the phone may have shown the control as applied).
const MEDIA_CONTROL_SAFETY: Duration = Duration::from_secs(1);
const LOW_BATTERY_PERCENT: u32 = 15;

#[derive(Default)]
pub struct PluginState {
    pub(crate) volume: Vec<Sink>,
    pub(crate) media: Vec<Session>,
    pub(crate) battery: Option<Battery>,
    // Device whose find-my-device request is currently ringing this PC.
    pub(crate) ringer: Option<String>,
    pub(crate) paused_by_call: bool,
    // Size of the phone's drawing surface for the digitizer, to normalise its coordinates.
    pub(crate) digitizer: (f64, f64),
    // One screen-share loop per phone: remote control of the main screen, or an extended screen.
    pub(crate) captures: std::collections::HashMap<String, Capture>,
    // The extra screen each extending phone owns, as a monitor id (0 until it has one). Phones keep
    // their own monitor when others come and go, so nobody else's windows move.
    pub(crate) screens: std::collections::HashMap<String, Arc<std::sync::atomic::AtomicU32>>,
    // The virtual monitor each phone switched on; dropping a lease removes only that phone's monitor.
    pub(crate) display_leases: std::collections::HashMap<String, crate::core::display_helper::DisplayLease>,
    // Phones whose camera this PC receives natively for the virtual webcam (see camera_rx.rs).
    pub(crate) camera_rx: std::collections::HashMap<String, CameraRx>,
    // When the UI was last asked to download the H.264 component, so a viewer's retries do not stack prompts.
    pub(crate) h264_prompted_at: Option<std::time::Instant>,
    // Last capability list each peer pushed, to notice when file access is granted or revoked.
    pub(crate) peer_capabilities: std::collections::HashMap<String, Vec<String>>,
    // When each paired device last drove the presenter dot or the remote input, by (device, mode).
    pub(crate) input_activity: std::collections::HashMap<(String, &'static str), std::time::Instant>,
    // The one device allowed to drive the presenter dot right now.
    pub(crate) presenter: Option<PresenterHolder>,
    // Volume requests not yet applied, by sink. A slider drag sends a request per step; only the
    // newest per sink is applied, and one reply goes out once the drag settles (apply_volume_requests).
    pub(crate) volume_pending: std::collections::HashMap<String, VolumeRequest>,
    pub(crate) volume_worker: bool,
    // The Windows change subscriptions for volume and media, alive only while a paired device is
    // connected (refresh_state_watchers), and where they deliver (set once by start_watchers).
    pub(crate) volume_watch: Option<volume::Watcher>,
    pub(crate) media_watch: Option<media::Watcher>,
    pub(crate) volume_events: Option<tokio::sync::mpsc::UnboundedSender<()>>,
    pub(crate) media_events: Option<tokio::sync::mpsc::UnboundedSender<Vec<Session>>>,
    // Set by a media control until the state that follows it has been sent (see media_control_sent);
    // the number tells a later control's wait apart from an earlier one's.
    pub(crate) media_control: Option<u64>,
    pub(crate) media_control_seq: u64,
}

#[derive(Default)]
pub(crate) struct VolumeRequest {
    volume: Option<u32>,
    muted: Option<bool>,
}

/// Whoever currently holds the single presenter slot. A guest holds it for as long as its socket
/// stays admitted; a paired device holds it while it keeps sending.
pub(crate) struct PresenterHolder {
    key: String,
    guest: bool,
    seen: std::time::Instant,
}

/// How long a paired device keeps the presenter slot after its last input.
const PRESENTER_LEASE: Duration = Duration::from_secs(15);

/// How long after its last input a paired device still counts as in a session; phones send nothing
/// while idle, so recent activity is the only sign of one.
const INPUT_LIVE_WINDOW: Duration = Duration::from_secs(15);

/// A running screen-share session to one phone.
pub(crate) struct Capture {
    handle: tokio::task::AbortHandle,
    started: std::time::Instant,
    display: crate::core::rtc_share::Display,
    // Where this phone's WebRTC answer and ICE candidates go.
    signals: tokio::sync::mpsc::UnboundedSender<crate::core::rtc_share::Signal>,
}

/// A running native camera session from one phone.
pub(crate) struct CameraRx {
    handle: tokio::task::AbortHandle,
    // Where the phone's WebRTC offer and ICE candidates go.
    signals: tokio::sync::mpsc::UnboundedSender<crate::core::camera_rx::CamSignal>,
    status: Arc<crate::core::camera_rx::Status>,
}

impl PluginState {
    /// Ends a phone's screen-share session and gives its screen up. Only this phone's virtual
    /// monitor is switched off, so the other phones' screens are left exactly as they are.
    fn drop_capture(&mut self, device_id: &str) {
        if let Some(capture) = self.captures.remove(device_id) {
            capture.handle.abort();
        }
        self.screens.remove(device_id);
        self.display_leases.remove(device_id);
    }
}


pub(crate) fn volume_packet(sinks: &[Sink]) -> LinkPacket {
    let list: Vec<_> = sinks
        .iter()
        .map(|s| json!({ "name": s.id, "description": s.name, "volume": s.volume, "muted": s.muted, "maxVolume": 100, "enabled": true }))
        .collect();
    LinkPacket::new("link.systemvolume", json!({ "sinkList": list }))
}

fn battery_packet(b: Battery) -> LinkPacket {
    let low = b.charge <= LOW_BATTERY_PERCENT && !b.is_charging;
    LinkPacket::new(
        "link.battery",
        json!({ "isCharging": b.is_charging, "currentCharge": b.charge, "batteryQuantity": 1, "thresholdEvent": if low { 1 } else { 0 } }),
    )
}

pub(crate) fn lock_packet(is_locked: bool, result: Option<bool>) -> LinkPacket {
    let mut body = json!({ "isLocked": is_locked });
    if let Some(ok) = result {
        body["lockResult"] = json!(ok);
    }
    LinkPacket::new("link.lock", body)
}

fn media_packet(sessions: &[Session]) -> LinkPacket {
    let Some(active) = sessions.iter().find(|s| s.is_playing).or_else(|| sessions.first()) else {
        return LinkPacket::new(
            "link.mpris",
            json!({
                "playerList": [], "player": "", "title": "No Active Media", "artist": "", "album": "", "isPlaying": false,
                "canPlay": false, "canPause": false, "canGoNext": false, "canGoPrevious": false, "canSeek": false,
                "volume": 100, "length": 0, "pos": 0, "supportAlbumArtPayload": false,
            }),
        );
    };
    LinkPacket::new(
        "link.mpris",
        json!({
            "playerList": sessions.iter().map(|s| s.player.clone()).collect::<Vec<_>>(),
            "player": active.player, "title": active.title, "artist": active.artist, "album": active.album,
            "isPlaying": active.is_playing, "canPlay": active.can_play, "canPause": active.can_pause,
            "canGoNext": active.can_go_next, "canGoPrevious": active.can_go_previous, "canSeek": active.can_seek,
            "volume": 100, "length": active.length_ms, "pos": active.pos_ms, "supportAlbumArtPayload": false,
        }),
    )
}

// Playback position moves every second; sending the whole state each time it does would cost bandwidth
// for nothing (no screen shows it), so only a real change (track, play state, controls) counts.
fn same_media(a: &[Session], b: &[Session]) -> bool {
    a.len() == b.len() && a.iter().zip(b).all(|(x, y)| Session { pos_ms: 0, ..x.clone() } == Session { pos_ms: 0, ..y.clone() })
}

impl DeviceManager {
    pub(crate) fn permissions(&self) -> &std::sync::Mutex<PermissionStore> {
        &self.stores.permission_store
    }

    pub(crate) fn allowed(&self, device_id: &str, key: &str) -> bool {
        self.permissions().lock().is_ok_and(|p| p.check(device_id, key))
    }

    async fn emit(&self, event: &str, payload: Value) {
        if let Some(app) = self.app_handle().await {
            let _ = app.emit(event, payload);
        }
    }

    pub(crate) async fn toast(&self, title: &str, body: &str) {
        self.effects().toast(self.app_handle().await.as_ref(), title, body);
    }

    // These read the peer table directly, not connected_peers (which also takes the plugin state's
    // lock), so callers holding that lock can use them.
    pub(crate) async fn paired_peer_ids(&self) -> Vec<String> {
        self.net.active_peers.read().await.values().filter(|p| p.trusted).map(|p| p.device_id.clone()).collect()
    }

    /// Paired device that currently owns this IP, if any (the UDP input relay identifies senders by address).
    pub(crate) async fn paired_device_at(&self, ip: &str) -> Option<String> {
        self.net.active_peers.read().await.values().find(|p| p.trusted && p.ip == ip).map(|p| p.device_id.clone())
    }

    async fn broadcast_permitted(&self, key: &str, packet: impl Fn() -> LinkPacket) {
        for id in self.paired_peer_ids().await {
            if self.allowed(&id, key) {
                let _ = self.send_link_packet(&id, packet()).await;
            }
        }
    }

    async fn broadcast_paired(&self, packet: impl Fn() -> LinkPacket) {
        for id in self.paired_peer_ids().await {
            let _ = self.send_link_packet(&id, packet()).await;
        }
    }

    pub async fn broadcast_to_paired(&self, packet_type: &str, body: Value) {
        self.broadcast_paired(|| LinkPacket::new(packet_type, body.clone())).await;
    }

    /// Pushes this device's state to every paired peer and asks each to push theirs back (UI reload).
    pub async fn resync_all(&self) {
        for id in self.paired_peer_ids().await {
            self.initial_sync(&id).await;
            let _ = self.send_link_packet(&id, LinkPacket::new("link.resync.request", json!({}))).await;
        }
    }

    /// Tells one peer which of this device's features it may currently use.
    pub async fn push_capabilities(&self, device_id: &str) {
        let capabilities = self.permissions().lock().map(|p| p.effective(device_id)).unwrap_or_default();
        let _ = self.send_link_packet(device_id, LinkPacket::new("link.capabilities", json!({ "capabilities": capabilities }))).await;
    }

    pub async fn push_all_capabilities(&self) {
        for id in self.paired_peer_ids().await {
            self.push_capabilities(&id).await;
        }
    }

    pub(crate) fn command_list_packet(&self) -> LinkPacket {
        let list = self.stores.run_commands.lock().map(|c| c.all()).unwrap_or_default();
        LinkPacket::new("link.runcommand", json!({ "commandList": serde_json::to_string(&list).unwrap_or_default(), "canAddCommand": false }))
    }

    /// Re-sends the command whitelist to every peer allowed to see it (after the user edits it).
    pub async fn broadcast_command_list(&self) {
        self.broadcast_permitted("runcommand", || self.command_list_packet()).await;
    }

    /// Sends a peer the full current state. Capabilities go first, so the peer's UI knows what to
    /// show before any state arrives.
    pub async fn initial_sync(&self, device_id: &str) {
        // A paired device always has a value for every permission (off for a switch added since it was paired),
        // so each check needs an explicit "on". A device whose setup step is still due gets it shown now.
        let setup_due = self.permissions().lock().map(|mut store| {
            store.ensure(device_id);
            store.is_setup_pending(device_id)
        });
        if setup_due.unwrap_or(false) {
            self.emit_event("permission-setup-needed", serde_json::json!({ "deviceId": device_id })).await;
        }
        self.push_capabilities(device_id).await;
        self.push_input_token(device_id).await;
        // The loopback transport tests (tests/transport_tls.rs) pair two in-process devices; they must not
        // start this PC's audio, display or location readers.
        if cfg!(test) {
            return;
        }
        // The volume and media watchers do not run while nothing is paired and connected: this starts
        // them (with the display setting) and reads volume and media fresh, since nothing was heard.
        self.refresh_screensaver().await;
        if self.allowed(device_id, "systemvolume") {
            self.refresh_volume().await;
        }
        if self.allowed(device_id, "mpris") {
            self.refresh_media().await;
        }
        let (battery, sinks, sessions) = {
            let state = self.plugin_state.lock().await;
            (state.battery, state.volume.clone(), state.media.clone())
        };
        if let Some(b) = battery {
            let _ = self.send_link_packet(device_id, battery_packet(b)).await;
        }
        if self.allowed(device_id, "systemvolume") && !sinks.is_empty() {
            let _ = self.send_link_packet(device_id, volume_packet(&sinks)).await;
        }
        if self.allowed(device_id, "mpris") {
            let _ = self.send_link_packet(device_id, media_packet(&sessions)).await;
        }
        if self.allowed(device_id, "clipboard") {
            let (content, timestamp) = clipboard::snapshot();
            let _ = self
                .send_link_packet(device_id, LinkPacket::new("link.clipboard.connect", json!({ "content": content, "timestamp": timestamp })))
                .await;
        }
        if self.allowed(device_id, "runcommand") {
            let _ = self.send_link_packet(device_id, self.command_list_packet()).await;
        }
        // Mesh case: the peer may host its own command list.
        let _ = self.send_link_packet(device_id, LinkPacket::new("link.runcommand.request", json!({ "requestCommandList": true }))).await;
        // "Last seen": a device allowed to locate this one gets the newest remembered position, so it
        // still has one if this laptop is later lost. Last, and with a short timeout: this is not a search.
        if self.allowed(device_id, "location")
            && let Ok(Ok(fix)) = tokio::task::spawn_blocking(|| location::locate(Duration::from_secs(6 * 3600), Duration::from_secs(3), false)).await
        {
            let _ = self.send_link_packet(device_id, LinkPacket::new("link.location", fix)).await;
        }
    }

    /// A new pairing starts with every feature on, by design; the user can switch any of them off.
    pub async fn on_paired(&self, device_id: &str, route: crate::core::permissions::PairRoute) {
        if let Ok(mut store) = self.permissions().lock() {
            store.init_defaults(device_id, route);
        }
        self.initial_sync(device_id).await;
    }

    pub fn forget_permissions(&self, device_id: &str) {
        if let Ok(mut store) = self.permissions().lock() {
            store.delete(device_id);
        }
    }

    pub fn get_permissions(&self) -> Value {
        self.permissions().lock().map(|p| p.all()).unwrap_or_default()
    }

    /// Applies switches from the UI, for paired devices and known keys only; devices and keys the update
    /// leaves out keep their values. A switch turned on is applied only with `allow_grants` (the UI's own
    /// switches pass it; anything else may only turn switches off). What a switch turned off had running stops at once.
    pub async fn set_permissions(&self, update: Value, allow_grants: bool) {
        let paired: Vec<String> = self.stores.trust_store.read().await.list().into_iter().map(|d| d.device_id).collect();
        let revoked = match self.permissions().lock() {
            Ok(mut store) => store.merge(&update, &paired, allow_grants),
            Err(_) => return,
        };
        for (device_id, key) in &revoked {
            self.on_permission_revoked(device_id, key).await;
        }
        self.push_all_capabilities().await;
    }

    /// Ends what a device was doing under a permission that was just switched off. Every request after
    /// this is refused by the dispatch anyway; this stops sessions that need no further request.
    async fn on_permission_revoked(&self, device_id: &str, key: &str) {
        self.net.input_relay.forget_input_senders();
        match key {
            "remotecontrol" => {
                self.stop_screen_share(device_id).await;
                self.kick_paired_input_guest(device_id, &["remotecontrol", "extendscreen"]).await;
            }
            "remoteinput" => {
                self.plugin_state.lock().await.digitizer = (0.0, 0.0);
                self.kick_paired_input_guest(device_id, &["touchpad"]).await;
            }
            "presenter" => {
                self.release_presenter(device_id).await;
                self.kick_paired_input_guest(device_id, &["presenter"]).await;
            }
            "joystick" => self.kick_paired_joystick(device_id).await,
            _ => return,
        }
        self.clear_input_activity(device_id).await;
    }

    pub(crate) async fn peer_name(&self, device_id: &str) -> String {
        self.net.active_peers.read().await.get(device_id).map(|p| p.device_name.clone()).unwrap_or_else(|| device_id.chars().take(8).collect())
    }

    /// Claims (or refreshes) the single presenter slot for `key`. Returns false while a different
    /// device holds it, in which case the caller must ignore that device's presenter input. Remote
    /// input and remote control are not limited: any number of devices may use them at once.
    pub(crate) async fn claim_presenter(&self, key: &str, guest: bool) -> bool {
        let mut state = self.plugin_state.lock().await;
        if let Some(holder) = &state.presenter
            && holder.key != key && (holder.guest || holder.seen.elapsed() < PRESENTER_LEASE) {
                return false;
            }
        state.presenter = Some(PresenterHolder { key: key.to_string(), guest, seen: std::time::Instant::now() });
        true
    }

    /// Frees the presenter slot if `key` holds it.
    pub(crate) async fn release_presenter(&self, key: &str) {
        let mut state = self.plugin_state.lock().await;
        if state.presenter.as_ref().is_some_and(|c| c.key == key) {
            state.presenter = None;
        }
    }

    pub(crate) async fn note_input_activity(&self, device_id: &str, mode: &'static str) {
        let previous = self.plugin_state.lock().await.input_activity.insert((device_id.to_string(), mode), std::time::Instant::now());
        // Input keeps the heartbeat at the busy pace; renewed at most once a second, not per line.
        if previous.is_none_or(|at| at.elapsed() > Duration::from_secs(1)) {
            self.mark_session(device_id, INPUT_LIVE_WINDOW).await;
        }
    }

    /// Whether a session with this device is live on this PC's side (for the heartbeat): this screen
    /// streamed to it, its camera received, its input in use, or this PC's audio playing to it.
    pub(crate) async fn session_active(&self, device_id: &str) -> bool {
        let live = {
            let state = self.plugin_state.lock().await;
            state.captures.contains_key(device_id)
                || state.camera_rx.contains_key(device_id)
                || state.input_activity.iter().any(|((id, _), at)| id == device_id && at.elapsed() < INPUT_LIVE_WINDOW)
        };
        live || self.audio_sink_serves(device_id)
    }

    pub async fn clear_input_activity(&self, device_id: &str) {
        let mut state = self.plugin_state.lock().await;
        state.input_activity.retain(|(id, _), _| id != device_id);
        state.drop_capture(device_id);
        if state.presenter.as_ref().is_some_and(|c| c.key == device_id) {
            state.presenter = None;
        }
        drop(state);
        self.emit_event("input-guest-roster-changed", serde_json::Value::Null).await;
    }

    /// Paired devices that drove the presenter or remote input lately; phones send nothing while
    /// idle, so recent activity is the only sign of a session.
    pub async fn paired_input_sessions(&self) -> Vec<Value> {

        let mut live: Vec<(String, &'static str)> = {
            let mut state = self.plugin_state.lock().await;
            state.input_activity.retain(|_, seen| seen.elapsed() < INPUT_LIVE_WINDOW);
            state.input_activity.keys().cloned().collect()
        };
        // A peer receiving this screen for remote control counts as a session too.
        let streaming: Vec<(String, &'static str)> = self
            .plugin_state
            .lock()
            .await
            .captures
            .iter()
            .map(|(id, c)| (id.clone(), if c.display == rtc_share::Display::Extended { "extendscreen" } else { "remotecontrol" }))
            .collect();
        for (target, mode) in streaming {
            // Whichever way the phone is connected, it is one session, not two.
            live.retain(|(id, m)| *id != target || *m == mode || !matches!(*m, "remotecontrol" | "extendscreen"));
            if !live.iter().any(|(id, m)| *id == target && *m == mode) {
                live.push((target, mode));
            }
        }
        let store = self.stores.trust_store.read().await;
        live.into_iter()
            .map(|(id, mode)| json!({ "deviceId": id, "name": store.get(&id).map(|d| d.device_name.clone()).unwrap_or_default(), "mode": mode }))
            .collect()
    }

    pub(crate) async fn digitizer_size(&self) -> (f64, f64) {
        self.plugin_state.lock().await.digitizer
    }

    /// Renames this device everywhere: identity file, discovery broadcasts, and every paired peer.
    pub async fn rename_self(&self, requested: &str) -> String {
        let current = self.stores.device_name.read().await.clone();
        let name = crate::core::identity::save_device_name(&self.stores.config_dir, requested)
            .unwrap_or_else(|_| crate::core::identity::received_device_name(requested).unwrap_or(current));
        *self.stores.device_name.write().await = name.clone();
        self.discovery.set_device_name(name.clone());
        self.emit("own-device-renamed", json!({ "newName": name })).await;
        self.broadcast_paired(|| LinkPacket::new("link.rename", json!({ "deviceName": name }))).await;
        name
    }

    /// Asks a paired, connected peer to rename itself (names are self-owned, so this is a request).
    pub async fn request_peer_rename(&self, device_id: &str, name: &str) -> Result<(), LinkError> {
        (self.send_link_packet(device_id, LinkPacket::new("link.rename.request", json!({ "deviceName": name })))
            .await
            .map_err(|_| "Device must be connected to be renamed".to_string())).map_err(crate::error::LinkError::from)
    }
}

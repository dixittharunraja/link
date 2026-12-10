use crate::error::LinkError;
use std::net::{Ipv4Addr, SocketAddr};
use std::sync::Arc;

use aws_lc_rs::rand::{SecureRandom, SystemRandom};
use serde_json::{json, Value};
use socket2::{Domain, Socket, Type};
use tokio::net::UdpSocket;

use crate::core::handlers::line_permissions;
use crate::core::input_crypto::{key_id_of, InputKey, ReplayWindow};
use crate::core::transport::DeviceManager;

// Low-latency path for phone input: one command line per UDP datagram (commands such as "move dx dy",
// "click left", "pmove dx dy", "dig x y true", "js ..."). The receiver hands each sender a random token
// over an authenticated TLS channel first: the control connection for a paired device
// ("link.input.token", a fresh one per connection), the WebSocket admission for an input guest or
// joystick ("inputToken" in "admitted"). The token never travels over UDP: each datagram is sealed with
// a key derived from it (core/input_crypto.rs), numbered, and taken at most once. A line acts only when
// its key belongs to a live session's token and it arrives from that session's address; what it may do
// then depends on the session: a paired device's permissions, or the mode a guest was admitted for.

pub const INPUT_RELAY_PORT: u16 = 1717;
pub const PACKET_TYPE_INPUT_TOKEN: &str = "link.input.token";

/// A fresh 256-bit token, as 64 hex characters.
pub fn new_input_token() -> String {
    let mut bytes = [0u8; 32];
    SystemRandom::new().fill(&mut bytes).expect("system random source");
    hex::encode(bytes)
}

/// Who a UDP input line comes from, once its token and address check out.
#[derive(Clone)]
enum InputSender {
    Paired(String),
    /// An admitted guest: the mode it was admitted for, and its device id when it is a paired device
    /// that joined as a guest (its switches then apply too).
    Guest(&'static str, Option<String>),
}

/// The permission a guest's admission mode stands for on the UDP relay. A remote-control or extending
/// guest sends its input over its WebSocket, not here.
fn guest_grant(mode: &str) -> Option<&'static str> {
    match mode {
        "presenter" => Some("presenter"),
        "touchpad" => Some("remoteinput"),
        _ => None,
    }
}

// Who an (address, token) pair resolved to, kept this long so a stream of lines does not take the peer table lock
// each time. Short, so a kicked or rotated token stops working almost at once; rotate_input_token and
// kick_input also clear it.
const SENDER_TTL: std::time::Duration = std::time::Duration::from_secs(2);

/// The receiving side's keys, by key id: one per live token, each with the counters it has taken.
/// A key stays (with its replay record) for as long as its token is live, and goes once it is not;
/// a dead token is random and never comes back, so dropping its record cannot reopen a replay.
struct RelayKey {
    token: String,
    key: InputKey,
    window: ReplayWindow,
}

/// The input relay's state, both directions. Owned by DeviceManager (net.input_relay).
pub struct InputRelay {
    // When each refusing address was last logged.
    refused_logged: std::sync::Mutex<std::collections::HashMap<String, std::time::Instant>>,
    senders: std::sync::Mutex<std::collections::HashMap<String, (String, InputSender, std::time::Instant)>>,
    keys: std::sync::Mutex<std::collections::HashMap<[u8; 8], RelayKey>>,
    // Bumped whenever a token may have been issued or withdrawn (a connection, an admitted guest or
    // controller, a rotation), so the receive task refreshes its key table only when something changed.
    tokens_version: std::sync::atomic::AtomicU64,
    // Sending side: the next counter per token this PC seals lines with.
    send_counters: std::sync::Mutex<std::collections::HashMap<String, u64>>,
    send_socket: std::sync::OnceLock<std::net::UdpSocket>,
}

impl Default for InputRelay {
    fn default() -> Self {
        Self {
            refused_logged: Default::default(),
            senders: Default::default(),
            keys: Default::default(),
            tokens_version: std::sync::atomic::AtomicU64::new(1),
            send_counters: Default::default(),
            send_socket: std::sync::OnceLock::new(),
        }
    }
}

impl InputRelay {
    /// Logs a refused UDP input line, at most once per sender address every 10 seconds; a refused
    /// sender usually keeps sending many lines a second.
    fn log_refused(&self, ip: &str, why: &str) {
        let Ok(mut map) = self.refused_logged.lock() else { return };
        let now = std::time::Instant::now();
        if map.get(ip).is_some_and(|t| now.duration_since(*t) < std::time::Duration::from_secs(10)) {
            return;
        }
        map.insert(ip.to_string(), now);
        log::warn!("Refused UDP input from {}: {}", ip, why);
    }

    pub(crate) fn forget_input_senders(&self) {
        self.input_tokens_changed();
        if let Ok(mut cache) = self.senders.lock() {
            cache.clear();
        }
    }

    /// Brings the key table in line with the live tokens: new ones get a key, gone ones lose theirs.
    fn sync_relay_keys(&self, live: &[String]) {
        let Ok(mut keys) = self.keys.lock() else { return };
        keys.retain(|_, k| live.contains(&k.token));
        for token in live {
            if !keys.values().any(|k| &k.token == token) {
                let key = InputKey::derive(token);
                keys.insert(key.id, RelayKey { token: token.clone(), key, window: ReplayWindow::default() });
            }
        }
    }

    pub(crate) fn input_tokens_changed(&self) {
        self.tokens_version.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    }

    /// Opens a datagram with the key it names: the token it was sealed for and its line, once per counter.
    fn open_datagram(&self, datagram: &[u8]) -> Result<(String, String), &'static str> {
        let id = key_id_of(datagram).ok_or("not a sealed input datagram")?;
        let mut keys = self.keys.lock().map_err(|_| "key table unavailable")?;
        let entry = keys.get_mut(&id).ok_or("no live session has this key")?;
        let (counter, line) = entry.key.open(datagram).ok_or("the datagram does not authenticate")?;
        if !entry.window.accept(counter) {
            return Err("a datagram was replayed or arrived too late");
        }
        Ok((entry.token.clone(), line))
    }

    /// The next counter for lines sealed with `token`, from 1 up, never reused while this app runs.
    /// Receivers issue a fresh token per connection, so a restarted app never meets an old one.
    fn next_send_counter(&self, token: &str, live: &[String]) -> u64 {
        let mut counters = self.send_counters.lock().unwrap_or_else(|e| e.into_inner());
        if counters.len() > 32 {
            counters.retain(|t, _| live.iter().any(|l| l == t));
        }
        let counter = counters.entry(token.to_string()).or_insert(0);
        *counter += 1;
        *counter
    }
}

/// When the receive task last rebuilt its key table, and from which token version. A datagram whose
/// key is unknown triggers a rebuild only if the tokens changed since, and at most every
/// MIN_KEY_REFRESH, so a flood of junk datagrams cannot make the one receive task re-read the peer
/// table for each.
struct KeyRefresh {
    version: u64,
    at: Option<std::time::Instant>,
}

const MIN_KEY_REFRESH: std::time::Duration = std::time::Duration::from_millis(250);

impl KeyRefresh {
    fn due(&self, relay: &InputRelay, now: std::time::Instant) -> bool {
        relay.tokens_version.load(std::sync::atomic::Ordering::Relaxed) != self.version && self.at.is_none_or(|at| now.duration_since(at) >= MIN_KEY_REFRESH)
    }
}

impl DeviceManager {
    pub async fn start_input_relay(self: &Arc<Self>) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let raw = Socket::new(Domain::IPV4, Type::DGRAM, None)?;
        let _ = raw.set_reuse_address(true);
        raw.set_nonblocking(true)?;
        raw.bind(&SocketAddr::new(Ipv4Addr::UNSPECIFIED.into(), INPUT_RELAY_PORT).into())?;
        let socket = UdpSocket::from_std(raw.into())?;
        log::info!("Input relay listening on UDP port {}", INPUT_RELAY_PORT);
        self.serve_input_relay(socket);
        Ok(())
    }

    /// Opens and acts on the input datagrams arriving on `socket` (the fixed port, or a test's own).
    pub(crate) fn serve_input_relay(self: &Arc<Self>, socket: UdpSocket) {
        let manager = self.clone();
        tokio::spawn(async move {
            let mut buf = [0u8; 2048];
            let mut refresh = KeyRefresh { version: 0, at: None };
            loop {
                let Ok((len, from)) = socket.recv_from(&mut buf).await else { continue };
                let ip = from.ip().to_string();
                if manager.is_blocked(&ip) {
                    continue;
                }
                let datagram = &buf[..len];
                // A key id not seen yet may belong to a token issued since: refresh the table first.
                let unknown = key_id_of(datagram).is_some_and(|id| manager.net.input_relay.keys.lock().is_ok_and(|k| !k.contains_key(&id)));
                let now = std::time::Instant::now();
                if unknown && refresh.due(&manager.net.input_relay, now) {
                    refresh = KeyRefresh { version: manager.net.input_relay.tokens_version.load(std::sync::atomic::Ordering::Relaxed), at: Some(now) };
                    manager.net.input_relay.sync_relay_keys(&manager.live_input_tokens().await);
                }
                match manager.net.input_relay.open_datagram(datagram) {
                    Ok((token, line)) => manager.handle_input_line(&ip, &token, line.trim()).await,
                    Err(why) => manager.net.input_relay.log_refused(&ip, why),
                }
            }
        });
    }

    /// Every token a UDP input datagram may currently be sealed with: paired sessions', admitted
    /// guests' and joined controllers'.
    async fn live_input_tokens(&self) -> Vec<String> {
        let mut tokens: Vec<String> = self.net.active_peers.read().await.values().filter(|p| p.trusted).map(|p| p.input_token.clone()).collect();
        tokens.extend(self.input_guest_tokens());
        #[cfg(desktop)]
        tokens.extend(self.joystick_tokens());
        tokens
    }

    /// Sends a paired peer the token its UDP input lines must be sealed with to be heard here.
    pub(crate) async fn push_input_token(&self, device_id: &str) {
        let token = self.net.active_peers.read().await.get(device_id).map(|p| p.input_token.clone());
        if let Some(token) = token {
            let _ = self.send_packet(device_id, PACKET_TYPE_INPUT_TOKEN, json!({ "token": token })).await;
        }
    }

    /// Replaces a paired peer's token (after a kick), so lines already in flight under the old
    /// one are dropped; the peer gets the new one for its next session.
    pub(crate) async fn rotate_input_token(&self, device_id: &str) {
        if let Some(peer) = self.net.active_peers.write().await.get_mut(device_id) {
            peer.input_token = new_input_token();
        }
        self.net.input_relay.forget_input_senders();
        self.push_input_token(device_id).await;
    }

    /// Keeps the token a paired peer issued for the lines this side sends it.
    pub(crate) async fn store_peer_input_token(&self, device_id: &str, body: &Value) {
        let Some(token) = body.get("token").and_then(Value::as_str).filter(|t| !t.is_empty()) else { return };
        if let Some(peer) = self.net.active_peers.write().await.get_mut(device_id) {
            peer.peer_input_token = Some(token.to_string());
        }
    }

    async fn input_sender(&self, ip: &str, token: &str) -> Option<InputSender> {
    // Keyed by the token: devices reached over the internet all show at the tunnel's address.
    if let Ok(cache) = self.net.input_relay.senders.lock()
        && let Some((cached_ip, sender, at)) = cache.get(token)
            && (matches!(sender, InputSender::Paired(_)) || cached_ip == ip) && at.elapsed() < SENDER_TTL {
                return Some(sender.clone());
            }
    let found = self.resolve_input_sender(ip, token).await;
    if let (Some(sender), Ok(mut cache)) = (&found, self.net.input_relay.senders.lock()) {
        if cache.len() >= 64 {
            cache.retain(|_, (_, _, at)| at.elapsed() < SENDER_TTL);
        }
        cache.insert(token.to_string(), (ip.to_string(), sender.clone(), std::time::Instant::now()));
    }
    found
    }

    async fn resolve_input_sender(&self, ip: &str, token: &str) -> Option<InputSender> {
        let (paired, why) = {
            let peers = self.net.active_peers.read().await;
            // The token's key sealed the line, so it names the device; the address is not checked (every
            // device reached over the internet shows at the tunnel's).
            let paired = peers.values().find(|p| p.trusted && p.input_token == token).map(|p| p.device_id.clone());
            // Only worked out for the log line below, when the line is refused.
            let why = if paired.is_some() {
                ""
            } else if peers.values().any(|p| p.input_token == token) {
                "the token's device is not paired"
            } else if peers.values().any(|p| p.ip == ip) {
                "a connected device sent an unknown or old token"
            } else {
                "no session matches"
            };
            (paired, why)
        };
        match paired {
            Some(id) => Some(InputSender::Paired(id)),
            None => {
                let guest = self.input_guest_mode(ip, token).map(|(mode, device)| InputSender::Guest(mode, device));
                if guest.is_none() {
                    self.net.input_relay.log_refused(ip, why);
                }
                guest
            }
        }
    }

    /// Whether this sender may act on a line that needs one of `needs` (core/handlers/input.rs,
    /// line_permissions): a paired device by its switches, a guest by the mode it was admitted for,
    /// and a paired device that joined as a guest by both.
    fn sender_may(&self, sender: &InputSender, needs: &[&str]) -> bool {
        match sender {
            InputSender::Paired(id) => needs.iter().any(|key| self.allowed(id, key)),
            InputSender::Guest(mode, device) => guest_grant(mode)
                .is_some_and(|grant| needs.contains(&grant) && device.as_deref().is_none_or(|id| self.allowed(id, grant))),
        }
    }

    pub(crate) async fn handle_input_line(&self, ip: &str, token: &str, line: &str) {
        // Controller state goes straight to the joystick helper, which checks its own tokens (a PC hosts them).
        #[cfg(desktop)]
        if let Some(state) = line.strip_prefix("js ") {
            self.joystick_state(ip, token, state).await;
            return;
        }
        let Some(sender) = self.input_sender(ip, token).await else { return };
        let needs = line_permissions(line);
        if !self.sender_may(&sender, needs) {
            self.net.input_relay.log_refused(ip, "the line needs a permission this sender does not have");
            return;
        }
        // The line's words, split once (no line has more than four that matter).
        let mut words = [""; 4];
        for (slot, word) in words.iter_mut().zip(line.split_whitespace()) {
            *slot = word;
        }
        let num = |i: usize| words[i].parse::<f64>().ok().filter(|v| v.is_finite());
        let presenting = needs == ["presenter"];

        if let InputSender::Paired(id) = &sender {
            // Only one device presents at a time; a paired device's presenter lines are dropped while
            // another one holds the slot. (An admitted guest holds it by being admitted.) Remote
            // input is open to any number of devices at once.
            if presenting && !self.claim_presenter(id, false).await {
                return;
            }
            if words[0] == "pmove" {
                self.note_input_activity(id, "presenter").await;
            } else if !presenting && words[0] != "special" {
                self.note_input_activity(id, "touchpad").await;
            }
        }

        let effects = self.effects();
        match words[0] {
            // Handed to the dot's own task: opening its window can take a while, and this runs on the
            // one task that receives every phone's input.
            "pmove" => {
                let step = |i: usize| crate::core::input_line::presenter_step(words[i]);
                if let (Some(dx), Some(dy)) = (step(1), step(2)) {
                    effects.presenter_move(self, dx, dy);
                }
            }
            "pstop" => effects.presenter_stop(self),
            "dig" => {
                let (Some(x), Some(y)) = (num(1), num(2)) else { return };
                let touching = words[3] == "true";
                let (width, height) = self.digitizer_size().await;
                let screen = self.screen_size().unwrap_or(crate::core::platform::ScreenSize { width: 1920.0, height: 1080.0 });
                let (screen_w, screen_h) = (screen.width, screen.height);
                let rx = (x / width.max(1.0)).clamp(0.0, 1.0);
                let ry = (y / height.max(1.0)).clamp(0.0, 1.0);
                effects.input(self, &format!("setpos {} {}", (rx * screen_w).round(), (ry * screen_h).round()));
                effects.input(self, &format!("touch {}", touching));
            }
            // special / move / click / hold / release / scroll / key / unicode / undo / redo
            _ => effects.input(self, line),
        }
    }

    /// The platform's screen in pixels; None when it does not know (or its adapter failed).
    pub(crate) fn screen_size(&self) -> Option<crate::core::platform::ScreenSize> {
        let controls = self.platform().controls.clone();
        crate::core::platform::guarded(|| controls.screen_size()).flatten()
    }

    /// Where input for `device_id` goes and the token it is sealed with: a paired device's own token, else the
    /// host this device joined as a guest when `device_id` is its address (with or without a port).
    pub(crate) async fn input_target(&self, device_id: &str) -> Result<(SocketAddr, String), LinkError> {
        let paired = self.net.active_peers.read().await.get(device_id).map(|peer| peer.peer_input_token.clone());
        if let Some(token) = paired {
            let token = token.ok_or_else(|| format!("Device {} has not enabled input yet", device_id))?;
            let to = self.endpoint(device_id, crate::core::internet::Service::InputRelay).await;
            return Ok((to.ok_or_else(|| format!("Device {} is not connected", device_id))?, token));
        }
        let host = device_id.parse::<SocketAddr>().map(|a| a.ip()).or_else(|_| device_id.parse()).map_err(|_| format!("Device {} is not connected", device_id))?;
        let token = self.guest_session_token(&host.to_string()).ok_or_else(|| format!("Device {} is not connected", device_id))?;
        Ok((SocketAddr::new(host, INPUT_RELAY_PORT), token))
    }

    /// Sends one input line to a paired phone's input relay (desktop acting as the controller),
    /// sealed with the token the phone issued for this connection.
    pub async fn send_input_line(&self, device_id: &str, line: &str) -> Result<(), LinkError> {
        let (to, token) = self.input_target(device_id).await?;
        self.send_sealed_to(to, &token, line).await
    }

    /// Seals `line` with `token` and sends it to the input relay at `to`.
    pub(crate) async fn send_sealed_to(&self, to: SocketAddr, token: &str, line: &str) -> Result<(), LinkError> {
        // Every token this device still sends with (paired devices', a joined guest host's, a joystick host's),
        // so pruning the counters never restarts one a receiver still holds.
        let mut live: Vec<String> = self.net.active_peers.read().await.values().filter_map(|p| p.peer_input_token.clone()).collect();
        live.extend(self.joined_guest_token());
        live.extend(self.joystick_client_token());
        live.push(token.to_string());
        let socket = match self.net.input_relay.send_socket.get() {
            Some(s) => s,
            None => {
                let bound = std::net::UdpSocket::bind("0.0.0.0:0").map_err(LinkError::other)?;
                self.net.input_relay.send_socket.get_or_init(|| bound)
            }
        };
        let datagram = InputKey::derive(token).seal(self.net.input_relay.next_send_counter(token, &live), line);
        socket.send_to(&datagram, to).map_err(LinkError::other)?;
        Ok(())
    }
}

// "Connect over the internet": reach paired devices away from the home network with a direct
// connection, no relay. A small rendezvous service (cloud/rendezvous, a Cloudflare Worker) only
// introduces two devices: each keeps one WebSocket to it, and a device that wants another sends it a
// WebRTC offer through it. WebRTC then finds a direct path (IPv6, or IPv4 through NAT with STUN), and
// Link's ordinary TLS connection runs inside a data channel on that path (internet/tunnel.rs), so the
// pinned certificates protect it exactly as on the LAN and the service never sees any content.
//
// Off by default: while on, the service learns this device's public address and when it is online.
// When no direct path exists (both ends behind strict NATs or a firewall that blocks UDP) the
// connection simply fails; a relay is documented in cloud/README.md for later.

mod forward;
mod service;
mod tunnel;

pub use service::Service;
#[cfg(test)]
pub(crate) use forward::{close_tunnel_for_test, open_raw_channel_for_test};
#[cfg(test)]
pub(crate) use tunnel::{link_in_process, restart_tunnel_for_test};

use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use base64::Engine;
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tokio::sync::{mpsc, Notify};
use tokio_tungstenite::tungstenite::Message;

use crate::core::transport::DeviceManager;

/// The setting that turns it on (Settings > Network & privacy).
pub const SETTING: &str = "internet_connect";

/// What a device signs to prove its address to the rendezvous service; matches SIGNED_PREFIX in
/// cloud/rendezvous/src/index.js and LinkInternet.java.
const SIGNED_PREFIX: &str = "link-rendezvous-v1:";
// Keeps the WebSocket (and the NAT entry under it) open; the service answers without waking up.
// Under the 100 s after which an idle connection through Cloudflare may be closed. The socket is
// only open while a paired device is missing, so at home with everything connected nothing runs.
const PING_EVERY: Duration = Duration::from_secs(90);
// A paired device the service said was offline is not asked again for this long: when it comes
// online it dials the devices it misses itself.
const OFFLINE_BACKOFF: Duration = Duration::from_secs(10 * 60);
// A dial that failed (no answer yet, or no path found this time) is tried again this soon, a couple of
// times, before it waits for the next ping: the first try often meets a device that just changed network.
const QUICK_RETRY: Duration = Duration::from_secs(10);
const QUICK_RETRIES: u32 = 2;
const RETRY_MIN: Duration = Duration::from_secs(5);
const RETRY_MAX: Duration = Duration::from_secs(5 * 60);
const HELLO_TIMEOUT: Duration = Duration::from_secs(15);

/// The setting holding a rendezvous service the user chose (their own, from cloud/rendezvous);
/// empty means the one built in.
pub const SERVER_SETTING: &str = "internet_server";

/// The rendezvous service built in at compile time (LINK_RENDEZVOUS_URL, e.g. `wss://link.example.com`).
/// A build without one still works with a server the user enters.
pub fn default_server() -> Option<&'static str> {
    option_env!("LINK_RENDEZVOUS_URL").map(str::trim).filter(|u| !u.is_empty())
}

/// Whether `server` is acceptable as a rendezvous address: a wss:// URL of sensible length, or empty
/// (the default).
pub fn valid_server(server: &str) -> bool {
    let server = server.trim();
    if server.is_empty() {
        return true;
    }
    let Some(rest) = server.strip_prefix("wss://") else { return false };
    let host = rest.split(['/', '?', '#']).next().unwrap_or_default();
    server.len() <= 256 && !host.is_empty() && !server.chars().any(|c| c.is_whitespace() || c.is_control())
}

/// What a device signs to prove its address; the contract fixture holds a test vector.
pub(crate) fn signed_message(nonce: &str) -> String {
    format!("{SIGNED_PREFIX}{nonce}")
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum SignalKind {
    Offer,
    Answer,
    // A new offer for a kept connection, after a change of network.
    Restart,
}

/// A WebRTC offer or answer one device sent another through the service.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Signal {
    pub kind: SignalKind,
    pub session: String,
    pub sdp: String,
}

/// Reads a signal's `data`, as LinkRendezvous.parseSignal does on the phone (contract: rendezvousSignals).
pub(crate) fn parse_signal(data: &Value) -> Option<Signal> {
    let kind = match data["kind"].as_str()? {
        "offer" => SignalKind::Offer,
        "answer" => SignalKind::Answer,
        "restart" => SignalKind::Restart,
        _ => return None,
    };
    let session = data["session"].as_str()?;
    let sdp = data["sdp"].as_str()?;
    let session_ok = !session.is_empty() && session.len() <= 64 && session.bytes().all(|b| b.is_ascii_alphanumeric());
    if !session_ok || sdp.is_empty() || sdp.len() > 12 * 1024 {
        return None;
    }
    Some(Signal { kind, session: session.to_string(), sdp: sdp.to_string() })
}

/// A device's address on the rendezvous service: the SHA-256 of its certificate, in lower-case hex.
pub fn address(cert_der: &[u8]) -> String {
    hex::encode(Sha256::digest(cert_der))
}

/// Whether a connection's address is one the tunnel made. Both ends of a tunnel hand Link's TLS
/// connection to the other over the loopback interface, so such a peer shows as 127.0.0.1.
pub fn is_tunnel_addr(ip: &str) -> bool {
    ip.parse::<std::net::IpAddr>().is_ok_and(|ip| ip.is_loopback())
}

#[derive(Default)]
pub struct Internet {
    // Woken when the setting changes or the network does: the rendezvous connection starts over.
    restart: Notify,
    // Messages for the rendezvous service while connected to it.
    outbox: std::sync::Mutex<Option<mpsc::UnboundedSender<String>>>,
    // Offers this device sent, waiting for their answer, by session id.
    waiting: std::sync::Mutex<HashMap<String, tokio::sync::oneshot::Sender<String>>>,
    // Paired devices the service said were offline, until when they are left alone.
    offline: std::sync::Mutex<HashMap<String, Instant>>,
    // Devices a tunnel is being set up to, so a second one is not started meanwhile.
    dialing: std::sync::Mutex<std::collections::HashSet<String>>,
    // Woken when a paired device disconnects, so a closed rendezvous connection opens again.
    missing: Notify,
    // Failed dials in a row, per device address, and the wake-up for their quick retry.
    failures: std::sync::Mutex<HashMap<String, u32>>,
    redial: Notify,
    // Set by a change of network: the open tunnels restart once the service is reached again.
    restart_tunnels: std::sync::atomic::AtomicBool,
    // Open tunnels, by device id. Two at once when both devices dialled: the transport keeps one session and
    // the other's tunnel closes with its control connection.
    tunnels: std::sync::Mutex<HashMap<String, Vec<Arc<tunnel::Tunnel>>>>,
    // The one-shot listeners (transfers, the speed test) a tunnel may lead to while they wait.
    one_shot: std::sync::Mutex<std::collections::HashSet<u16>>,
    // Tests run each device's services on ports of their own; None is the control connection.
    #[cfg(test)]
    test_ports: std::sync::Mutex<HashMap<Option<Service>, u16>>,
}

impl Internet {
    /// Where this device's own `service` listens (None: the control connection), for channels the other end opens.
    fn local_port(&self, service: Option<Service>) -> u16 {
        #[cfg(test)]
        if let Some(port) = self.test_ports.lock().ok().and_then(|p| p.get(&service).copied()) {
            return port;
        }
        service.map_or(crate::core::transport::LINK_PORT, Service::port)
    }

    /// The device's newest open tunnel.
    fn tunnel(&self, device_id: &str) -> Option<Arc<tunnel::Tunnel>> {
        self.tunnels.lock().ok()?.get(device_id)?.last().cloned()
    }

    fn offers_one_shot(&self, port: u16) -> bool {
        self.one_shot.lock().is_ok_and(|ports| ports.contains(&port))
    }

    #[cfg(test)]
    pub(crate) fn set_local_port_for_test(&self, service: Option<Service>, port: u16) {
        if let Ok(mut ports) = self.test_ports.lock() {
            ports.insert(service, port);
        }
    }

    /// The setting or the network changed: reconnect to the service (or stop) and redial.
    pub fn restart(&self) {
        if let Ok(mut offline) = self.offline.lock() {
            offline.clear();
        }
        if let Ok(mut failures) = self.failures.lock() {
            failures.clear();
        }
        if self.tunnels.lock().is_ok_and(|t| !t.is_empty()) {
            self.restart_tunnels.store(true, std::sync::atomic::Ordering::SeqCst);
        }
        self.restart.notify_one();
    }

    /// Counts a dial to `addr`; a failure answers how soon to try again, if it is to be tried soon at all.
    fn note_dial(&self, addr: &str, ok: bool) -> Option<Duration> {
        let mut failures = self.failures.lock().ok()?;
        if ok {
            failures.remove(addr);
            return None;
        }
        let count = failures.entry(addr.to_string()).or_default();
        *count += 1;
        (*count <= QUICK_RETRIES).then_some(QUICK_RETRY)
    }

    /// A paired device disconnected: it may now need reaching over the internet.
    pub fn peer_lost(&self) {
        self.missing.notify_one();
    }

    fn send(&self, to: &str, data: Value) -> bool {
        let msg = json!({ "t": "signal", "to": to, "data": data }).to_string();
        self.outbox.lock().ok().and_then(|o| o.as_ref().map(|tx| tx.send(msg).is_ok())).unwrap_or(false)
    }
}

impl DeviceManager {
    /// The rendezvous service in use: the user's own, else the built-in one.
    pub(crate) fn internet_server(&self) -> Option<String> {
        let chosen = self.stores.settings.lock().ok().and_then(|s| s.get_value(SERVER_SETTING)).and_then(|v| v.as_str().map(str::to_string));
        chosen.map(|s| s.trim().to_string()).filter(|s| !s.is_empty() && valid_server(s)).or_else(|| default_server().map(str::to_string))
    }

    fn internet_enabled(&self) -> bool {
        self.stores.settings.lock().is_ok_and(|s| s.get_bool(SETTING, false)) && self.internet_server().is_some()
    }

    /// Whether every paired device is connected by some route and none through a tunnel; then nobody
    /// needs the service. A tunnel keeps it, to carry the tunnel's restart after a change of network.
    async fn all_paired_connected(&self) -> bool {
        if self.net.internet.tunnels.lock().is_ok_and(|t| !t.is_empty()) {
            return false;
        }
        let trusted = self.stores.trust_store.read().await.list();
        let peers = self.net.active_peers.read().await;
        trusted.iter().all(|d| peers.contains_key(&d.device_id) || self.is_blocked(&d.device_id))
    }

    /// Keeps a connection to the rendezvous service while the setting is on. Costs nothing while off.
    pub fn start_internet(self: &Arc<Self>) {
        let manager = self.clone();
        tokio::spawn(async move {
            let mut retry = RETRY_MIN;
            loop {
                if !manager.internet_enabled() {
                    manager.net.internet.restart.notified().await;
                    continue;
                }
                if manager.all_paired_connected().await {
                    tokio::select! {
                        _ = manager.net.internet.restart.notified() => {}
                        _ = manager.net.internet.missing.notified() => {}
                    }
                    continue;
                }
                let started = Instant::now();
                match manager.rendezvous_session().await {
                    Ok(()) => retry = RETRY_MIN,
                    Err(e) => log::info!("Rendezvous connection ended: {}", e),
                }
                if let Ok(mut outbox) = manager.net.internet.outbox.lock() {
                    *outbox = None;
                }
                if started.elapsed() > RETRY_MAX {
                    retry = RETRY_MIN;
                }
                tokio::select! {
                    _ = tokio::time::sleep(retry) => {}
                    _ = manager.net.internet.restart.notified() => {}
                }
                retry = (retry * 2).min(RETRY_MAX);
            }
        });
    }

    /// One connection to the service: prove this device's address, then pass messages until it ends
    /// or the setting or network changes (Ok).
    async fn rendezvous_session(self: &Arc<Self>) -> Result<(), String> {
        let base = self.internet_server().ok_or("no rendezvous address")?;
        let my_cert = crate::core::transport::tls::parse_raw_der(&self.identity.cert_pem);
        let url = format!("{}/v1/ws?address={}", base.trim_end_matches('/'), address(&my_cert));
        let (socket, _) = tokio::time::timeout(HELLO_TIMEOUT, tokio_tungstenite::connect_async(url.as_str()))
            .await
            .map_err(|_| "the rendezvous service did not answer")?
            .map_err(|e| e.to_string())?;
        let (mut sink, mut stream) = socket.split();

        let handshake = async {
            while let Some(msg) = stream.next().await {
                let Message::Text(text) = msg.map_err(|e| e.to_string())? else { continue };
                let msg: Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
                match msg["t"].as_str() {
                    Some("challenge") => {
                        let nonce = msg["nonce"].as_str().ok_or("challenge without a nonce")?;
                        let sig = sign(&self.identity.key_pem, nonce)?;
                        let b64 = base64::engine::general_purpose::STANDARD;
                        let hello = json!({ "t": "hello", "cert": b64.encode(&my_cert), "sig": b64.encode(sig) });
                        sink.send(Message::text(hello.to_string())).await.map_err(|e| e.to_string())?;
                    }
                    Some("ready") => return Ok(()),
                    _ => {}
                }
            }
            Err("the rendezvous service closed the connection".to_string())
        };
        tokio::time::timeout(HELLO_TIMEOUT, handshake).await.map_err(|_| "no answer to the hello")??;
        log::info!("Connected to the rendezvous service");

        let (tx, mut rx) = mpsc::unbounded_channel::<String>();
        if let Ok(mut outbox) = self.net.internet.outbox.lock() {
            *outbox = Some(tx);
        }
        if self.net.internet.restart_tunnels.swap(false, std::sync::atomic::Ordering::SeqCst) {
            let tunnels: Vec<_> = self.net.internet.tunnels.lock().map(|t| t.values().flatten().cloned().collect()).unwrap_or_default();
            for tunnel in tunnels {
                tokio::spawn(async move {
                    if let Err(e) = tunnel.restart().await {
                        log::info!("[Internet] restart failed, redialling: {}", e);
                    }
                });
            }
        }
        self.dial_missing_over_internet().await;

        let mut ping = tokio::time::interval_at(tokio::time::Instant::now() + PING_EVERY, PING_EVERY);
        loop {
            tokio::select! {
                msg = stream.next() => {
                    let Some(msg) = msg else { return Err("closed by the service".into()) };
                    match msg.map_err(|e| e.to_string())? {
                        Message::Text(text) => self.on_rendezvous_message(&text).await,
                        Message::Close(_) => return Err("closed by the service".into()),
                        _ => {}
                    }
                }
                Some(out) = rx.recv() => sink.send(Message::text(out)).await.map_err(|e| e.to_string())?,
                _ = ping.tick() => {
                    // Everyone reconnected (at home, say): close until a device goes missing again.
                    if self.all_paired_connected().await {
                        let _ = sink.send(Message::Close(None)).await;
                        return Ok(());
                    }
                    sink.send(Message::text("ping")).await.map_err(|e| e.to_string())?;
                    // A device that dropped since is asked again here rather than on a timer of its own.
                    self.dial_missing_over_internet().await;
                }
                _ = self.net.internet.redial.notified() => self.dial_missing_over_internet().await,
                _ = self.net.internet.restart.notified() => {
                    let _ = sink.send(Message::Close(None)).await;
                    return Ok(());
                }
            }
        }
    }

    async fn on_rendezvous_message(self: &Arc<Self>, text: &str) {
        let Ok(msg) = serde_json::from_str::<Value>(text) else { return };
        match msg["t"].as_str() {
            Some("signal") => {
                let Some(from) = msg["from"].as_str() else { return };
                let Some(Signal { kind, session, sdp }) = parse_signal(&msg["data"]) else { return };
                match kind {
                    SignalKind::Offer => {
                        let Some(device_id) = self.paired_device_with_address(from).await else {
                            log::info!("Ignored an internet connection offer from a device that is not paired");
                            return;
                        };
                        if self.is_blocked(&device_id) || self.net.active_peers.read().await.contains_key(&device_id) {
                            return;
                        }
                        let (manager, from) = (self.clone(), from.to_string());
                        tokio::spawn(async move { tunnel::answer(manager, from, device_id, session, sdp).await });
                    }
                    SignalKind::Restart => {
                        let Some(device_id) = self.paired_device_with_address(from).await else { return };
                        let Some(tunnel) = self.net.internet.tunnel(&device_id) else { return };
                        let (manager, from) = (self.clone(), from.to_string());
                        tokio::spawn(async move {
                            match tunnel.answer_restart(sdp).await {
                                Ok(sdp) => {
                                    manager.net.internet.send(&from, json!({ "kind": "answer", "session": session, "sdp": sdp }));
                                }
                                Err(e) => log::info!("[Internet] could not answer a restart: {}", e),
                            }
                        });
                    }
                    SignalKind::Answer => {
                        if let Some(waiter) = self.net.internet.waiting.lock().ok().and_then(|mut w| w.remove(&session)) {
                            let _ = waiter.send(sdp);
                        }
                    }
                }
            }
            Some("offline") => {
                if let (Some(to), Ok(mut offline)) = (msg["to"].as_str(), self.net.internet.offline.lock()) {
                    offline.insert(to.to_string(), Instant::now() + OFFLINE_BACKOFF);
                }
            }
            _ => {}
        }
    }

    /// The paired device whose certificate hashes to `addr`.
    async fn paired_device_with_address(&self, addr: &str) -> Option<String> {
        self.stores
            .trust_store
            .read()
            .await
            .list()
            .into_iter()
            .find(|d| address(&crate::core::transport::tls::parse_raw_der(&d.cert_pem)) == addr)
            .map(|d| d.device_id)
    }

    /// Offers a tunnel to each paired device that is not connected by any route.
    async fn dial_missing_over_internet(self: &Arc<Self>) {
        if !self.internet_enabled() {
            return;
        }
        let connected: std::collections::HashSet<String> = self.net.active_peers.read().await.keys().cloned().collect();
        let trusted = self.stores.trust_store.read().await.list();
        let now = Instant::now();
        for device in trusted {
            if connected.contains(&device.device_id) || self.is_blocked(&device.device_id) {
                continue;
            }
            let addr = address(&crate::core::transport::tls::parse_raw_der(&device.cert_pem));
            let resting = self.net.internet.offline.lock().is_ok_and(|o| o.get(&addr).is_some_and(|until| now < *until));
            let fresh = self.net.internet.dialing.lock().is_ok_and(|mut d| d.insert(addr.clone()));
            if resting || !fresh {
                if fresh {
                    self.net.internet.dialing.lock().map(|mut d| d.remove(&addr)).ok();
                }
                continue;
            }
            let manager = self.clone();
            tokio::spawn(async move {
                let result = tunnel::dial(&manager, &device.device_id, &addr).await;
                manager.net.internet.dialing.lock().map(|mut d| d.remove(&addr)).ok();
                let retry = manager.net.internet.note_dial(&addr, result.is_ok());
                if let Err(e) = result {
                    log::info!("Internet connection to {} failed: {}", device.device_id, e);
                }
                if let Some(wait) = retry {
                    tokio::time::sleep(wait).await;
                    manager.net.internet.redial.notify_one();
                }
            });
        }
    }
}

/// The public STUN server a peer connection asks for its public address, used only when the other
/// device is reached over the internet. LinkInternet.STUN and STUN_URL in useViewerStream.ts match.
pub const STUN: &str = "stun:stun.cloudflare.com:3478";

/// WebRTC settings for a session with a device: on the LAN no STUN server (it would only learn that a
/// session is starting) and IPv4 sockets as before; over the internet STUN and IPv6 too, so the
/// session's own video finds a direct path like the tunnel did.
pub(crate) fn session_ice(remote: bool) -> (webrtc::peer_connection::RTCConfiguration, Vec<String>) {
    use webrtc::peer_connection::{RTCConfigurationBuilder, RTCIceServer};
    if !remote {
        return (RTCConfigurationBuilder::new().build(), vec!["0.0.0.0:0".to_string()]);
    }
    let config = RTCConfigurationBuilder::new()
        .with_ice_servers(vec![RTCIceServer { urls: vec![STUN.to_string()], ..Default::default() }])
        .build();
    (config, internet_bind_addrs())
}

/// The addresses WebRTC binds to reach a device over the internet: the one this device's internet
/// traffic leaves from, per family (IPv6 first-class: on most mobile networks it needs no NAT). A
/// wildcard would bind every adapter, virtual machines' host-only networks and idle VPNs included,
/// which can never reach the other device and only fill the log with failed sends.
pub(crate) fn internet_bind_addrs() -> Vec<String> {
    bind_addrs(outbound_ip("1.1.1.1:53"), outbound_ip("[2606:4700:4700::1111]:53"))
}

/// The local address the system would send from to reach `target`; connecting a UDP socket sends nothing.
fn outbound_ip(target: &str) -> Option<std::net::IpAddr> {
    let target: std::net::SocketAddr = target.parse().ok()?;
    let socket = std::net::UdpSocket::bind(if target.is_ipv4() { "0.0.0.0:0" } else { "[::]:0" }).ok()?;
    socket.connect(target).ok()?;
    let ip = socket.local_addr().ok()?.ip();
    (!ip.is_unspecified() && !ip.is_loopback()).then_some(ip)
}

/// One bind address per family with a route; with none at all, the wildcards, so the connection still binds.
fn bind_addrs(v4: Option<std::net::IpAddr>, v6: Option<std::net::IpAddr>) -> Vec<String> {
    let addrs: Vec<String> = [v4, v6].into_iter().flatten().map(|ip| std::net::SocketAddr::new(ip, 0).to_string()).collect();
    if addrs.is_empty() { vec!["0.0.0.0:0".to_string(), "[::]:0".to_string()] } else { addrs }
}

impl DeviceManager {
    /// Where a paired, connected device's `service` is reached from here: its own address on the LAN (or
    /// Tailscale), and through the tunnel a loopback forwarder this device runs. None when the device is
    /// not connected, not paired, or its tunnel is gone.
    pub(crate) async fn endpoint(&self, device_id: &str, service: Service) -> Option<std::net::SocketAddr> {
        let port = match self.route(device_id).await? {
            Ok(ip) => return Some(std::net::SocketAddr::new(ip, service.port())),
            Err(tunnel) => tunnel.forwarder_port(service).await,
        };
        let port = port.inspect_err(|e| log::warn!("[Internet] no {} forwarder: {}", service.label(), e)).ok()?;
        Some(std::net::SocketAddr::from(([127, 0, 0, 1], port)))
    }

    /// Where the device's one-shot listener on `port` is reached from here, for one connection.
    pub(crate) async fn one_shot_endpoint(&self, device_id: &str, port: u16) -> Option<std::net::SocketAddr> {
        let port = match self.route(device_id).await? {
            Ok(ip) => return Some(std::net::SocketAddr::new(ip, port)),
            Err(tunnel) => tunnel.one_shot_port(port).await,
        };
        let port = port.inspect_err(|e| log::warn!("[Internet] no one-shot forwarder: {}", e)).ok()?;
        Some(std::net::SocketAddr::from(([127, 0, 0, 1], port)))
    }

    /// Lets the other device's tunnel reach this device's one-shot listener on `port` until the guard drops.
    pub(crate) fn offer_one_shot(self: &Arc<Self>, port: u16) -> OneShot {
        if let Ok(mut ports) = self.net.internet.one_shot.lock() {
            ports.insert(port);
        }
        OneShot { manager: self.clone(), port }
    }

    /// A paired, connected device's own address, or its tunnel.
    async fn route(&self, device_id: &str) -> Option<Result<std::net::IpAddr, Arc<tunnel::Tunnel>>> {
        let ip = self.net.active_peers.read().await.get(device_id).filter(|p| p.trusted).map(|p| p.ip.clone())?;
        let ip: std::net::IpAddr = ip.parse().ok()?;
        if !ip.is_loopback() {
            return Some(Ok(ip));
        }
        // A loopback peer with no tunnel is one whose tunnel is closing (or not registered yet): its address
        // would lead to this device's own services. Tests run their devices on this machine.
        match self.net.internet.tunnel(device_id) {
            Some(tunnel) => Some(Err(tunnel)),
            None if cfg!(test) => Some(Ok(ip)),
            None => None,
        }
    }

    /// Whether `cert` (DER) is the certificate pinned for paired, connected `device_id`. Over the internet whoever
    /// relays the tunnel could answer a feature's connection in the device's place; this is how a client knows.
    pub(crate) async fn is_pinned_cert(&self, device_id: &str, cert: &[u8]) -> bool {
        use sha2::Digest;
        self.peer_endpoint(device_id).await.is_some_and(|(_, pinned)| hex::encode(sha2::Sha256::digest(cert)) == pinned)
    }

    /// Whether a connected device is reached through the internet tunnel.
    pub(crate) async fn reached_over_internet(&self, device_id: &str) -> bool {
        self.net.active_peers.read().await.get(device_id).is_some_and(|p| is_tunnel_addr(&p.ip))
    }
}

/// A one-shot listener offered through the tunnels; dropping it withdraws the offer.
pub(crate) struct OneShot {
    manager: Arc<DeviceManager>,
    port: u16,
}

impl Drop for OneShot {
    fn drop(&mut self) {
        if let Ok(mut ports) = self.manager.net.internet.one_shot.lock() {
            ports.remove(&self.port);
        }
    }
}

/// Signs SIGNED_PREFIX + nonce with this device's TLS key (ECDSA P-256, DER signature).
pub(crate) fn sign(key_pem: &str, nonce: &str) -> Result<Vec<u8>, String> {
    use aws_lc_rs::signature::{EcdsaKeyPair, ECDSA_P256_SHA256_ASN1_SIGNING};
    let rng = aws_lc_rs::rand::SystemRandom::new();
    let key_der = crate::core::transport::tls::parse_raw_der(key_pem);
    let pair = EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_ASN1_SIGNING, &key_der).map_err(|e| format!("unusable key: {e}"))?;
    let sig = pair.sign(&rng, signed_message(nonce).as_bytes()).map_err(|e| format!("signing failed: {e}"))?;
    Ok(sig.as_ref().to_vec())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn webrtc_binds_only_the_routed_addresses() {
        let v4: std::net::IpAddr = "192.0.2.10".parse().unwrap();
        let v6: std::net::IpAddr = "2001:db8::5".parse().unwrap();
        assert_eq!(bind_addrs(Some(v4), Some(v6)), ["192.0.2.10:0", "[2001:db8::5]:0"]);
        assert_eq!(bind_addrs(Some(v4), None), ["192.0.2.10:0"]);
        // With no route at all it still binds, as before.
        assert_eq!(bind_addrs(None, None), ["0.0.0.0:0", "[::]:0"]);
        // Traffic to this device's own loopback is not a way out.
        assert_eq!(outbound_ip("127.0.0.1:9"), None);
    }

    #[test]
    fn a_failed_dial_is_retried_soon_twice_then_left_to_the_ping() {
        let internet = Internet::default();
        let retries: Vec<_> = (0..3).map(|_| internet.note_dial("a", false)).collect();
        assert_eq!(retries, [Some(QUICK_RETRY), Some(QUICK_RETRY), None]);
        // Success starts the count over.
        assert_eq!(internet.note_dial("a", true), None);
        assert_eq!(internet.note_dial("a", false), Some(QUICK_RETRY));
        assert_eq!(internet.note_dial("b", false), Some(QUICK_RETRY), "each device counts on its own");
    }
    #[test]
    fn a_server_must_be_a_wss_url() {
        assert!(valid_server(""));
        assert!(valid_server("wss://link.example.com"));
        assert!(!valid_server("ws://link.example.com"));
        assert!(!valid_server("https://link.example.com"));
        assert!(!valid_server("wss://"));
        assert!(!valid_server("wss://a b.com"));
        assert!(!valid_server(&format!("wss://{}.com", "a".repeat(260))));
    }

    #[test]
    fn only_loopback_counts_as_a_tunnel() {
        assert!(is_tunnel_addr("127.0.0.1"));
        assert!(is_tunnel_addr("::1"));
        assert!(!is_tunnel_addr("192.168.1.5"));
        assert!(!is_tunnel_addr("100.64.0.1"));
    }

    #[test]
    fn the_signature_verifies_with_the_certificate_key() {
        use aws_lc_rs::signature::{UnparsedPublicKey, ECDSA_P256_SHA256_ASN1};
        let key = rcgen::KeyPair::generate_for(&rcgen::PKCS_ECDSA_P256_SHA256).unwrap();
        let sig = sign(&key.serialize_pem(), "00ff").unwrap();
        let public = UnparsedPublicKey::new(&ECDSA_P256_SHA256_ASN1, key.public_key_raw());
        assert!(public.verify(b"link-rendezvous-v1:00ff", &sig).is_ok());
        assert!(public.verify(b"link-rendezvous-v1:00fe", &sig).is_err());
    }
}

// The TLS control channel between paired devices: the listener and dialler, one read loop per
// connection, the heartbeat, and the table of connected peers. What arrives on a connection is
// handled in dispatch.rs, pairing in pair_flow.rs, and TLS set-up in tls.rs.

use crate::error::LinkError;
mod dispatch;
mod pair_flow;
pub(crate) mod tls;

use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{mpsc, Notify, RwLock};
use sha2::Digest;
use rustls::pki_types::ServerName;
use rustls::server::ServerConfig;
use rustls::client::ClientConfig;
use tokio_rustls::{TlsAcceptor, TlsConnector};

use crate::core::identity::DeviceIdentity;
use crate::core::packet::{LinkPacket, PacketStreamReader, PACKET_TYPE_HEARTBEAT, PACKET_TYPE_IDENTITY};
use crate::core::pairing::{IncomingPair, OutgoingPair};
use crate::core::identity::compute_cert_fingerprint;
use crate::core::trust::TrustStore;
use crate::core::discovery::DiscoveryManager;
use crate::core::fs_client::FsClient;
use crate::core::fs_transfer::Transfers;
use crate::core::guest::GuestHub;
use crate::core::handlers::Effects;
use crate::core::input_guest::InputGuests;
#[cfg(desktop)]
use crate::core::joystick::Joystick;
use crate::core::mount::MountService;
use crate::core::audio_sink::AudioSink;
use crate::core::portal::Portal;
use crate::core::walkie_talkie::WalkieTalkie;
use crate::core::host::PluginState;
use crate::core::permissions::PermissionStore;
#[cfg(desktop)]
use crate::core::plugins::runcommand::RunCommands;
use crate::core::settings::{Blocklist, SettingsStore};

// TCP port of the TLS control channel. Distinct from the UDP discovery port (discovery.rs).
pub const LINK_PORT: u16 = 1739;

// The heartbeat: a side
// sends a ping only when it has sent nothing at all on the connection for the interval, which is
// HEARTBEAT_BUSY while it has a live session with that peer (screen or camera stream, input, a file
// transfer, audio, a speed test) and HEARTBEAT_IDLE otherwise. A connection on which nothing at all
// (any packet counts) arrived for DEAD_AFTER is closed, whatever the mode. TCP keepalive (KEEPALIVE_*)
// notices a link that died without a word in between.
pub(crate) const HEARTBEAT_BUSY: Duration = Duration::from_secs(4);
pub(crate) const HEARTBEAT_IDLE: Duration = Duration::from_secs(25);
pub(crate) const DEAD_AFTER: Duration = Duration::from_secs(80);
const KEEPALIVE_IDLE: Duration = Duration::from_secs(30);
const KEEPALIVE_INTERVAL: Duration = Duration::from_secs(10);
// A connection silent this long loses a duplicate-connection tie-break to a fresh one. Well above
// HEARTBEAT_IDLE, so a live connection that
// is merely between pings is never mistaken for a dead one.
const STALE_AFTER_MS: i64 = 60_000;
const DIAL_TIMEOUT: Duration = Duration::from_secs(5);
// How long walkie-talkie signalling keeps a peer at the busy heartbeat pace.
pub(crate) const WALKIE_SESSION: Duration = Duration::from_secs(60);
// A TLS handshake that has not finished by then is not going to; generous for a slow phone.
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(15);
// A connection that has not identified itself by then is dropped, so silent or trickling sockets
// cannot pile up.
const IDENTIFY_TIMEOUT: Duration = Duration::from_secs(30);
// Inbound connections that have not identified themselves yet; more are refused until one does.
const MAX_UNIDENTIFIED: usize = 32;
// Per connection, how many slow requests (see SPAWNED_PACKETS) may run at once before the read
// loop waits for one to finish.
const MAX_SLOW_IN_FLIGHT: usize = 8;
// Plugin packets whose handling can take a while (disk, a full resync) and whose order relative to
// the packets after them does not matter: each is answered on its own (fs replies carry their
// requestId). They run off the read loop so a big directory listing does not hold up input,
// heartbeats or audio. Anything order-sensitive (volume drags, media keys, input, signalling)
// stays inline.
const SPAWNED_PACKETS: &[&str] = &["link.resync.request", "link.audiosink.query", "link.remotemic.query"];
// The scanned QR's addresses are dialled this far apart, the first to identify itself winning.
const QR_DIAL_STAGGER: Duration = Duration::from_millis(250);
// How long a dialled device has to identify itself.
const FIND_PEER_TIMEOUT: Duration = Duration::from_secs(5);
// How long a pair request may go unanswered before the requester is told it failed.
const PAIR_TIMEOUT: Duration = Duration::from_secs(60);
// Bytes taken from a control connection per read.
const READ_BUF: usize = 64 * 1024;

/// What a scanned QR proves about the device it was shown on: its key fingerprint, and the one-time token.
pub struct ScanProof {
    pub fingerprint: String,
    pub token: String,
}

pub struct PeerSession {
    pub device_id: String,
    pub device_name: String,
    pub device_type: String,
    pub ip: String,
    pub cert_pem: String,
    pub cert_der: Vec<u8>,
    pub trusted: bool,
    pub incoming_capabilities: Vec<String>,
    pub outgoing_capabilities: Vec<String>,
    pub tx: mpsc::Sender<LinkPacket>,
    // The pair request the peer sent and this side has not answered (core/pairing.rs, v2).
    pub(crate) incoming_pairing: Option<IncomingPair>,
    // The pair request this side sent and has no answer to yet.
    outgoing_pairing: Option<OutgoingPair>,
    // Whether this connection was already told it is not paired here.
    notified_not_paired: bool,
    // When this connection last received anything, a way to end it, and whether a session is live on it.
    pub(crate) last_rx: Arc<AtomicI64>,
    pub(crate) shutdown: Arc<Notify>,
    pub(crate) busy: Arc<Busy>,
    // UDP input secrets (core/input_relay.rs): the one this side issued and expects on lines from
    // the peer, and the one the peer issued for lines sent to it.
    pub(crate) input_token: String,
    pub(crate) peer_input_token: Option<String>,
    // The Tailscale address the peer advertised, kept so pairing can remember it.
    tailscale_ip: Option<String>,
}

/// What the connection's own read loop shares with the packet handler, the writer and the heartbeat.
#[derive(Clone)]
struct Link {
    outbound: bool,
    // When this connection last received anything, and last sent anything (ms since the epoch).
    last_rx: Arc<AtomicI64>,
    last_tx: Arc<AtomicI64>,
    shutdown: Arc<Notify>,
    // Bounds this connection's SPAWNED_PACKETS handlers.
    slow: Arc<tokio::sync::Semaphore>,
    // The peer's device id, once it identified itself.
    peer: Arc<std::sync::OnceLock<String>>,
    busy: Arc<Busy>,
}

/// Whether this side has a live session with the peer, for the heartbeat's interval: until when a
/// feature last said so (mark_session), and a wake-up for a heartbeat sleeping at the idle pace.
#[derive(Default)]
pub(crate) struct Busy {
    until_ms: AtomicI64,
    wake: Notify,
}

impl Busy {
    fn active(&self) -> bool {
        self.until_ms.load(Ordering::Relaxed) > now_ms()
    }
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

/// TCP keepalive on a control connection, so a peer that vanished without closing is noticed even
/// between heartbeats. How many probes is the OS's (platform::os).
fn enable_keepalive(stream: &TcpStream) {
    let keepalive = socket2::TcpKeepalive::new().with_time(KEEPALIVE_IDLE).with_interval(KEEPALIVE_INTERVAL);
    let keepalive = crate::core::platform::os::keepalive_probes(keepalive);
    if let Err(e) = socket2::SockRef::from(stream).set_tcp_keepalive(&keepalive) {
        log::debug!("Could not enable TCP keepalive: {}", e);
    }
}

/// The packet types the UI listens for (bridge.ts reports them whenever its handlers change): a
/// type as is, or a prefix ending in "*". Plugin packets nobody listens for are not emitted.
#[derive(Default)]
pub struct PacketSubscriptions {
    exact: std::collections::HashSet<String>,
    prefixes: Vec<String>,
}

impl PacketSubscriptions {
    pub fn new(keys: Vec<String>) -> Self {
        let mut subs = Self::default();
        for key in keys {
            match key.strip_suffix('*') {
                Some(prefix) => subs.prefixes.push(prefix.to_string()),
                None => {
                    subs.exact.insert(key);
                }
            }
        }
        subs
    }

    pub fn wants(&self, packet_type: &str) -> bool {
        self.exact.contains(packet_type) || self.prefixes.iter().any(|p| packet_type.starts_with(p.as_str()))
    }
}

fn string_list(value: Option<&serde_json::Value>) -> Vec<String> {
    value
        .and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect())
        .unwrap_or_default()
}

impl PeerSession {
    pub(crate) fn to_json(&self) -> serde_json::Value {
        serde_json::json!({
            "deviceId": self.device_id,
            "deviceName": self.device_name,
            "deviceType": self.device_type,
            "ipAddress": self.ip,
            "link": if crate::core::identity::is_remote_addr(&self.ip) { "remote" } else { "lan" },
            "trusted": self.trusted,
            "incomingCapabilities": self.incoming_capabilities,
            "outgoingCapabilities": self.outgoing_capabilities,
        })
    }
}

/// What the PC keeps on disk: who is trusted and what each device may do, and this PC's own settings.
pub struct Stores {
    pub(crate) trust_store: Arc<RwLock<TrustStore>>,
    pub(crate) permission_store: Arc<std::sync::Mutex<PermissionStore>>,
    #[cfg(desktop)]
    pub(crate) run_commands: Arc<std::sync::Mutex<RunCommands>>,
    pub(crate) settings: Arc<std::sync::Mutex<SettingsStore>>,
    pub(crate) blocklist: Arc<std::sync::Mutex<Blocklist>>,
    pub(crate) device_name: Arc<tokio::sync::RwLock<String>>,
    pub(crate) config_dir: std::path::PathBuf,
}

/// Pairing in progress: when new devices may pair, and requests waiting for the other side.
pub struct Pairing {
    // When new devices may pair, and the one-time token in this device's QR (core/pairing_window.rs).
    pub(crate) pairing_window: Arc<std::sync::Mutex<crate::core::pairing_window::PairingWindow>>,
    // send_pair_request waiting for the peer's nonce (or a refusal), by device id.
    pub(crate) pair_waiters: std::sync::Mutex<HashMap<String, tokio::sync::oneshot::Sender<Result<String, crate::core::error::LinkError>>>>,
    // Pair-request timestamps already offered, and by which certificate (core/pairing.rs).
    pub(crate) replay_guard: std::sync::Mutex<crate::core::pairing::PairReplayGuard>,
    // A few pair requests per address a minute is plenty for a person retrying.
    pub(crate) request_limiter: crate::core::ratelimit::PromptLimiter,
}

/// The live connections and what they need: TLS identity, the peer table and who waits on it.
pub struct Net {
    pub(crate) active_peers: Arc<RwLock<HashMap<String, PeerSession>>>,
    // Woken whenever a connection identifies itself, for callers waiting on a peer to appear.
    pub(crate) peers_changed: Arc<Notify>,
    pub(crate) server_config: Arc<ServerConfig>,
    /// The browser portal's TLS (see DeviceManager::new).
    pub(crate) portal_tls: Arc<ServerConfig>,
    pub(crate) client_config: Arc<ClientConfig>,
    pub(crate) my_cert_der: Vec<u8>,
    pub(crate) speedtest_waiters: Arc<tokio::sync::Mutex<HashMap<String, mpsc::Sender<LinkPacket>>>>,
    // What the UI listens for. None until the UI first reports, so nothing is lost while it loads.
    pub(crate) ui_packets: std::sync::RwLock<Option<PacketSubscriptions>>,
    pub(crate) input_relay: crate::core::input_relay::InputRelay,
    pub(crate) internet: crate::core::internet::Internet,
    // The host hearing devices come and go (core/peer_watch.rs); none on a PC.
    pub(crate) peer_watch: std::sync::Mutex<Option<tokio::task::AbortHandle>>,
}

/// Files: browsing other devices, transfers in flight, and mounted drives.
pub struct Files {
    pub(crate) fs_clients: Arc<tokio::sync::Mutex<HashMap<String, Arc<FsClient>>>>,
    pub(crate) transfers: Arc<Transfers>,
    pub(crate) mounts: Arc<tokio::sync::Mutex<HashMap<String, MountService>>>,
    pub(crate) shares: crate::core::share::Shares,
    pub(crate) file_server: crate::core::fs_server::FileServer,
    pub(crate) stream: std::sync::OnceLock<crate::core::fs_stream::StreamServer>,
    pub(crate) picks: crate::core::picked::Picks,
}

/// Sessions with guests and the tools built on them.
pub struct Features {
    pub(crate) guests: Arc<GuestHub>,
    pub(crate) input_guests: Arc<InputGuests>,
    // A PC hosting controllers (core/joystick.rs); any device as a controller (core/joystick_client.rs).
    #[cfg(desktop)]
    pub(crate) joystick: Arc<Joystick>,
    pub(crate) joystick_client: crate::core::joystick_client::JoystickClient,
    pub(crate) walkie: Arc<WalkieTalkie>,
    pub(crate) portal: Arc<Portal>,
    pub(crate) audio: Arc<AudioSink>,
    // Guest, joystick and web portal admission prompts per address.
    pub(crate) prompt_limiter: crate::core::ratelimit::PromptLimiter,
    // Where the platform reports device changes (core/device.rs); set once when the watchers start.
    pub(crate) device_news: std::sync::OnceLock<Arc<crate::core::platform::DeviceWatch>>,
    /// Held across a whole refresh_device_watch, so a connect's start and a disconnect's stop reach the
    /// platform in the order they were decided.
    pub(crate) device_watch_turn: tokio::sync::Mutex<()>,
    pub(crate) clipboard: crate::core::plugins::clipboard::Guard,
}

pub struct DeviceManager {
    pub(crate) identity: DeviceIdentity,
    pub(crate) discovery: Arc<DiscoveryManager>,
    pub(crate) stores: Stores,
    pub(crate) pairing: Pairing,
    pub(crate) net: Net,
    pub(crate) files: Files,
    pub(crate) features: Features,
    pub(crate) plugin_state: Arc<tokio::sync::Mutex<PluginState>>,
    // What packets and input lines act through; the dispatch tests put a recorder here (handlers/effects.rs).
    pub(crate) effects: std::sync::OnceLock<Box<dyn Effects>>,
    // The host's storage, shell and folders (core/platform); set once when the core starts, defaults in tests.
    platform: std::sync::RwLock<Arc<crate::core::platform::Platform>>,
}

/// Binds `addr`, trying again (waits doubling from `first_wait` up to 30 s) while it is taken: the previous run
/// still closing, or another program for a while. Without it the device stays unreachable until a restart.
pub(crate) async fn bind_retrying(addr: SocketAddr, first_wait: Duration) -> TcpListener {
    let mut wait = first_wait;
    loop {
        match TcpListener::bind(addr).await {
            Ok(listener) => return listener,
            Err(e) => {
                log::warn!("Could not listen on {addr} ({e}); trying again in {} s", wait.as_secs_f32());
                tokio::time::sleep(wait).await;
                wait = (wait * 2).min(Duration::from_secs(30));
            }
        }
    }
}

impl DeviceManager {
    pub(crate) fn platform(&self) -> Arc<crate::core::platform::Platform> {
        self.platform.read().map(|p| p.clone()).unwrap_or_default()
    }

    /// This app's own folders, which no peer may reach and the UI may not send (fs_server::own_dirs).
    pub(crate) fn own_dirs(&self) -> Vec<std::path::PathBuf> {
        crate::core::fs_server::own_dirs(&self.stores.config_dir, &self.platform().cache_dir)
    }

    pub(crate) fn set_platform(&self, platform: crate::core::platform::Platform) {
        if let Ok(mut p) = self.platform.write() {
            *p = Arc::new(platform);
        }
    }

    pub fn new(
        identity: DeviceIdentity,
        trust_store: Arc<RwLock<TrustStore>>,
        discovery: Arc<DiscoveryManager>,
        config_dir: &std::path::Path,
    ) -> Result<Arc<Self>, Box<dyn std::error::Error + Send + Sync>> {
        let (certs, key, cert_der) = tls::parse_pem(&identity.cert_pem, &identity.key_pem)?;

        let server_config = ServerConfig::builder()
            .with_client_cert_verifier(Arc::new(tls::AnyClientCert))
            .with_single_cert(certs.clone(), key.clone_key())?;

        // The web portal's HTTPS: the same certificate, but a browser presents none of its own. Browsers do not
        // trust it (no authority signs a certificate for a home-network address), so a guest accepts it once.
        let portal_tls = ServerConfig::builder().with_no_client_auth().with_single_cert(certs.clone(), key.clone_key())?;

        let client_config = ClientConfig::builder_with_protocol_versions(&[&rustls::version::TLS13, &rustls::version::TLS12])
            .dangerous()
            .with_custom_certificate_verifier(Arc::new(tls::TofuCertVerifier))
            .with_client_auth_cert(certs, key)?;

        let initial_name = identity.device_name.clone();
        Ok(Arc::new(Self {
            identity,
            discovery,
            stores: Stores {
                trust_store,
                permission_store: Arc::new(std::sync::Mutex::new(PermissionStore::load(config_dir))),
                #[cfg(desktop)]
                run_commands: Arc::new(std::sync::Mutex::new(RunCommands::load(config_dir))),
                settings: Arc::new(std::sync::Mutex::new(SettingsStore::load(config_dir))),
                blocklist: Arc::new(std::sync::Mutex::new(Blocklist::load(config_dir))),
                device_name: Arc::new(tokio::sync::RwLock::new(initial_name)),
                config_dir: config_dir.to_path_buf(),
            },
            pairing: Pairing {
                pairing_window: Arc::new(std::sync::Mutex::new(Default::default())),
                pair_waiters: std::sync::Mutex::new(HashMap::new()),
                replay_guard: std::sync::Mutex::new(Default::default()),
                request_limiter: crate::core::ratelimit::PromptLimiter::new(5, std::time::Duration::from_secs(60)),
            },
            net: Net {
                active_peers: Arc::new(RwLock::new(HashMap::new())),
                peers_changed: Arc::new(Notify::new()),
                server_config: Arc::new(server_config),
                portal_tls: Arc::new(portal_tls),
                client_config: Arc::new(client_config),
                my_cert_der: cert_der,
                speedtest_waiters: Arc::new(tokio::sync::Mutex::new(HashMap::new())),
                ui_packets: std::sync::RwLock::new(None),
                input_relay: Default::default(),
                internet: Default::default(),
                peer_watch: std::sync::Mutex::new(None),
            },
            files: Files {
                fs_clients: Arc::new(tokio::sync::Mutex::new(HashMap::new())),
                transfers: Arc::new(Transfers::default()),
                mounts: Arc::new(tokio::sync::Mutex::new(HashMap::new())),
                shares: Default::default(),
                file_server: Default::default(),
                stream: std::sync::OnceLock::new(),
                picks: Default::default(),
            },
            features: Features {
                guests: Arc::new(GuestHub::default()),
                input_guests: Arc::new(InputGuests::default()),
                #[cfg(desktop)]
                joystick: Arc::new(Joystick::default()),
                joystick_client: Default::default(),
                walkie: Arc::new(WalkieTalkie::default()),
                portal: Arc::new(Portal::default()),
                audio: Arc::new(AudioSink::default()),
                prompt_limiter: crate::core::ratelimit::PromptLimiter::new(5, std::time::Duration::from_secs(60)),
                device_news: std::sync::OnceLock::new(),
                device_watch_turn: tokio::sync::Mutex::new(()),
                clipboard: Default::default(),
            },
            plugin_state: Arc::new(tokio::sync::Mutex::new(PluginState::default())),
            effects: std::sync::OnceLock::new(),
            platform: std::sync::RwLock::default(),
        }))
    }

    /// Tells `host` when devices connect and disconnect, in place of any earlier one. Called inside the core's runtime.
    pub fn set_peer_watch(self: &Arc<Self>, host: Arc<dyn crate::core::platform::PeerWatch>) {
        let watch = crate::core::peer_watch::start(Arc::downgrade(self), host);
        if let Ok(mut current) = self.net.peer_watch.lock()
            && let Some(old) = current.replace(watch)
        {
            old.abort();
        }
    }

    pub fn set_packet_subscriptions(&self, keys: Vec<String>) {
        if let Ok(mut subs) = self.net.ui_packets.write() {
            *subs = Some(PacketSubscriptions::new(keys));
        }
    }

    /// Hands a plugin packet the core did not consume to the UI, if anything there listens for it.
    async fn emit_peer_packet(&self, device_id: &str, pkt: &LinkPacket) {
        let wanted = self.net.ui_packets.read().map_or(true, |subs| subs.as_ref().is_none_or(|s| s.wants(&pkt.packet_type)));
        if !wanted {
            return;
        }
        crate::core::events::emit("peer-packet", serde_json::json!({
            "deviceId": device_id,
            "type": pkt.packet_type,
            "body": pkt.body,
        }));
    }

    /// Opens pairing and returns the token for the QR now on screen.
    pub fn open_pairing_window(&self) -> String {
        let token = self.pairing.pairing_window.lock().map(|mut w| w.open(std::time::Instant::now())).unwrap_or_default();
        // The reconnect loop announces to the whole tailnet while the window is open (reconnect.rs).
        self.discovery.redial_signal().notify_one();
        token
    }

    /// A fresh QR token (the last was used or is expiring); None when pairing is closed.
    pub fn refresh_pairing_token(&self) -> Option<String> {
        self.pairing.pairing_window.lock().ok().and_then(|mut w| w.refresh(std::time::Instant::now()))
    }

    pub fn close_pairing_window(&self) {
        if let Ok(mut window) = self.pairing.pairing_window.lock() {
            window.close();
        }
    }

    /// This device's key fingerprint, the one the QR carries.
    pub fn fingerprint(&self) -> &str {
        &self.identity.fingerprint
    }

    pub async fn start_server(self: Arc<Self>) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let addr: SocketAddr = format!("0.0.0.0:{}", LINK_PORT).parse()?;
        let listener = bind_retrying(addr, Duration::from_secs(1)).await;
        log::info!("Link TCP TLS Server listening on port {}", LINK_PORT);

        let manager = self.clone();
        tokio::spawn(async move {
            let acceptor = TlsAcceptor::from(manager.net.server_config.clone());
            // Held by each inbound connection until it identifies itself.
            let unidentified = Arc::new(tokio::sync::Semaphore::new(MAX_UNIDENTIFIED));
            loop {
                if let Ok((stream, remote_addr)) = listener.accept().await {
                    let Ok(permit) = unidentified.clone().try_acquire_owned() else {
                        log::warn!("Refusing a connection from {}: too many connections have not identified themselves", remote_addr);
                        continue;
                    };
                    let _ = stream.set_nodelay(true);
                    enable_keepalive(&stream);
                    let acc = acceptor.clone();
                    let mgr = manager.clone();
                    tokio::spawn(async move {
                        match tokio::time::timeout(HANDSHAKE_TIMEOUT, acc.accept(stream)).await {
                            Ok(Ok(tls_stream)) => {
                                let peer_cert = tls_stream.get_ref().1.peer_certificates().and_then(|c| c.first()).map(|c| c.to_vec());
                                let (read_half, write_half) = tokio::io::split(tls_stream);
                                mgr.handle_connection(read_half, write_half, remote_addr.ip().to_string(), peer_cert, false, Some(permit)).await;
                            }
                            Ok(Err(e)) => log::warn!("TLS accept from {} failed: {}", remote_addr, e),
                            Err(_) => log::warn!("TLS accept from {} timed out", remote_addr),
                        }
                    });
                }
            }
        });

        Ok(())
    }

    pub async fn connect_to(self: &Arc<Self>, host: &str, port: u16) -> Result<String, LinkError> {
        let addr = format!("{}:{}", host, port);
        let stream = tokio::time::timeout(DIAL_TIMEOUT, TcpStream::connect(&addr))
            .await
            .map_err(|_| format!("Connect error: {} did not answer", addr))?
            .map_err(|e| format!("Connect error: {}", e))?;
        let _ = stream.set_nodelay(true);
        enable_keepalive(&stream);
        let connector = TlsConnector::from(self.net.client_config.clone());
        let server_name = ServerName::try_from("link.local".to_string()).map_err(LinkError::other)?;

        let tls_stream = tokio::time::timeout(HANDSHAKE_TIMEOUT, connector.connect(server_name, stream))
            .await
            .map_err(|_| format!("TLS Handshake error: {} did not finish the handshake", addr))?
            .map_err(|e| {
                log::warn!("TLS handshake with {} failed: {}", addr, e);
                format!("TLS Handshake error: {}", e)
            })?;
        let peer_cert = tls_stream.get_ref().1.peer_certificates().and_then(|c| c.first()).map(|c| c.to_vec());
        let (read_half, write_half) = tokio::io::split(tls_stream);
        let (mgr, ip) = (self.clone(), host.to_string());
        tokio::spawn(async move {
            mgr.handle_connection(read_half, write_half, ip, peer_cert, true, None).await;
        });

        Ok("Connected".to_string())
    }

    pub(crate) async fn handle_connection<R, W>(
        self: Arc<Self>,
        mut reader: R,
        mut writer: W,
        remote_ip: String,
        peer_cert: Option<Vec<u8>>,
        outbound: bool,
        // An inbound connection's place among those not yet identified, given up once it identifies.
        mut unidentified_permit: Option<tokio::sync::OwnedSemaphorePermit>,
    ) where
        R: AsyncReadExt + Unpin + Send + 'static,
        W: AsyncWriteExt + Unpin + Send + 'static,
    {
        let (tx, mut rx) = mpsc::channel::<LinkPacket>(64);

        let identity_body = serde_json::json!({
            "deviceId": self.identity.device_id,
            "deviceName": self.stores.device_name.read().await.clone(),
            "deviceType": self.identity.device_type,
            "incomingCapabilities": self.identity.incoming_capabilities,
            "outgoingCapabilities": self.identity.outgoing_capabilities,
            "tailscaleIp": crate::core::identity::tailscale_ip(),
        });
        let initial_packet = LinkPacket::new(PACKET_TYPE_IDENTITY, identity_body);
        let _ = tx.send(initial_packet).await;

        let link = Link {
            outbound,
            last_rx: Arc::new(AtomicI64::new(now_ms())),
            last_tx: Arc::new(AtomicI64::new(now_ms())),
            shutdown: Arc::new(Notify::new()),
            slow: Arc::new(tokio::sync::Semaphore::new(MAX_SLOW_IN_FLIGHT)),
            peer: Arc::new(std::sync::OnceLock::new()),
            busy: Arc::new(Busy::default()),
        };

        let last_tx = link.last_tx.clone();
        tokio::spawn(async move {
            while let Some(pkt) = rx.recv().await {
                if let Ok(bytes) = pkt.serialize() {
                    if writer.write_all(&bytes).await.is_err() {
                        break;
                    }
                    let _ = writer.flush().await;
                    last_tx.store(now_ms(), Ordering::Relaxed);
                }
            }
        });

        let heartbeat = tokio::spawn(self.clone().heartbeat(tx.clone(), link.clone()));

        let mut stream_reader = PacketStreamReader::new();
        // On the heap so the connection's future stays small; big enough for several TLS records
        // (16 KB each) per read, so a burst of packets is not taken 4 KB at a time.
        let mut buf = vec![0u8; READ_BUF];
        let mut peer_dev_id: Option<String> = None;
        let mut end_reason = "superseded by a better connection";

        let identify_deadline = tokio::time::Instant::now() + IDENTIFY_TIMEOUT;
        loop {
            // Until the peer identifies itself it gets IDENTIFY_TIMEOUT in all, however it trickles bytes.
            let deadline = if peer_dev_id.is_none() {
                identify_deadline.min(tokio::time::Instant::now() + DEAD_AFTER)
            } else {
                tokio::time::Instant::now() + DEAD_AFTER
            };
            let read = tokio::select! {
                _ = link.shutdown.notified() => break, // superseded by a better connection to the same device
                read = tokio::time::timeout_at(deadline, reader.read(&mut buf)) => read,
            };
            match read {
                Err(_) => {
                    end_reason = if peer_dev_id.is_none() { "never identified itself" } else { "silent past DEAD_AFTER" };
                    break;
                }
                Ok(Ok(0)) => {
                    end_reason = "closed by the peer";
                    break;
                }
                Ok(Ok(n)) => {
                    link.last_rx.store(now_ms(), Ordering::Relaxed);
                    let packets = stream_reader.push(&buf[..n]);
                    for pkt in packets {
                        self.process_incoming_packet(&pkt, &remote_ip, peer_cert.as_deref(), &tx, &mut peer_dev_id, &link).await;
                    }
                    if stream_reader.overflowed() {
                        end_reason = "sent a packet past the size limit";
                        break;
                    }
                    if peer_dev_id.is_some() {
                        stream_reader.set_limit(crate::core::packet::MAX_LINE);
                        unidentified_permit.take();
                    }
                }
                Ok(Err(e)) => {
                    log::debug!("Read from {} failed: {}", remote_ip, e);
                    end_reason = "read error";
                    break;
                }
            }
        }
        heartbeat.abort();

        if let Some(dev_id) = peer_dev_id {
            let mut peers = self.net.active_peers.write().await;
            // A newer connection may have replaced this one; only remove this connection's entry.
            if peers.get(&dev_id).is_some_and(|p| p.tx.same_channel(&tx)) {
                log::info!("Disconnected from {} ({}): {}", dev_id, remote_ip, end_reason);
                peers.remove(&dev_id);
                self.net.input_relay.input_tokens_changed();
            } else {
                return;
            }
            drop(peers);
            // A paired device that dropped off is redialled at once, not on the reconnect loop's next tick.
            self.discovery.redial_signal().notify_one();
            self.net.internet.peer_lost();
            self.unmount_device(&dev_id).await;
            self.refresh_device_watch().await;
            crate::core::events::emit("device-disconnected", serde_json::json!({ "deviceId": dev_id }));
        }
    }

    /// Pings the peer whenever this side has sent nothing for the heartbeat interval: HEARTBEAT_BUSY
    /// while a session with the peer is live, HEARTBEAT_IDLE otherwise. Sleeps until the next one is
    /// due, and is woken early when a session starts, so an idle connection costs one wake-up per
    /// HEARTBEAT_IDLE at most.
    async fn heartbeat(self: Arc<Self>, tx: mpsc::Sender<LinkPacket>, link: Link) {
        loop {
            let busy = link.busy.active() || match link.peer.get() {
                Some(id) => self.session_active(id).await,
                None => false,
            };
            let interval = if busy { HEARTBEAT_BUSY } else { HEARTBEAT_IDLE };
            let quiet = Duration::from_millis(now_ms().saturating_sub(link.last_tx.load(Ordering::Relaxed)).max(0) as u64);
            if quiet >= interval {
                let ping = LinkPacket::new(PACKET_TYPE_HEARTBEAT, serde_json::json!({ "reply": false }));
                if tx.send(ping).await.is_err() {
                    return;
                }
                // The writer stamps it once written; stamped here too so a slow write does not ping twice.
                link.last_tx.store(now_ms(), Ordering::Relaxed);
                continue;
            }
            tokio::select! {
                _ = tokio::time::sleep(interval - quiet) => {}
                _ = link.busy.wake.notified() => {}
            }
            if tx.is_closed() {
                return;
            }
        }
    }

    /// Notes that a session with `device_id` is live for at least `for_how_long`, so the heartbeat runs
    /// at the busy pace (and starts doing so now, if it was idle).
    pub(crate) async fn mark_session(&self, device_id: &str, for_how_long: Duration) {
        let busy = self.net.active_peers.read().await.get(device_id).map(|p| p.busy.clone());
        let Some(busy) = busy else { return };
        let until = now_ms() + for_how_long.as_millis() as i64;
        let was = busy.until_ms.fetch_max(until, Ordering::Relaxed);
        if was <= now_ms() {
            busy.wake.notify_one();
        }
    }

    /// For tests: the peer's connection is gone (as when its socket closes).
    #[cfg(test)]
    pub(crate) async fn remove_test_peer(&self, device_id: &str) {
        self.net.active_peers.write().await.remove(device_id);
    }

    /// For tests: a paired, connected peer at `ip` whose outgoing packets land in the returned
    /// receiver, and the token its UDP input lines must be sealed with.
    #[cfg(test)]
    pub(crate) async fn insert_test_peer(&self, device_id: &str, ip: &str) -> (mpsc::Receiver<LinkPacket>, String) {
        self.insert_test_peer_with_cert(device_id, ip, "").await
    }

    /// For tests: as insert_test_peer, presenting the certificate `cert_pem` (so a payload connection to or
    /// from it is pinned to that certificate).
    #[cfg(test)]
    pub(crate) async fn insert_test_peer_with_cert(&self, device_id: &str, ip: &str, cert_pem: &str) -> (mpsc::Receiver<LinkPacket>, String) {
        use base64::Engine;
        let body: String = cert_pem.lines().filter(|l| !l.starts_with("-----")).collect();
        let cert_der = base64::engine::general_purpose::STANDARD.decode(body).unwrap_or_default();
        let (tx, rx) = mpsc::channel(256);
        let token = crate::core::input_relay::new_input_token();
        let session = PeerSession {
            device_id: device_id.to_string(),
            device_name: "Test phone".to_string(),
            device_type: "phone".to_string(),
            ip: ip.to_string(),
            cert_pem: cert_pem.to_string(),
            cert_der,
            trusted: true,
            incoming_capabilities: Vec::new(),
            outgoing_capabilities: Vec::new(),
            tx,
            incoming_pairing: None,
            outgoing_pairing: None,
            notified_not_paired: false,
            last_rx: Arc::new(AtomicI64::new(now_ms())),
            shutdown: Arc::new(Notify::new()),
            busy: Arc::new(Busy::default()),
            input_token: token.clone(),
            peer_input_token: None,
            tailscale_ip: None,
        };
        self.net.active_peers.write().await.insert(device_id.to_string(), session);
        (rx, token)
    }

    pub async fn connected_peers(&self) -> Vec<serde_json::Value> {
        let mut peers: Vec<serde_json::Value> = self.net.active_peers.read().await.values().map(PeerSession::to_json).collect();
        // What each peer said this PC may use on it (its last link.capabilities), when it said so.
        let allowed = self.plugin_state.lock().await.peer_capabilities.clone();
        let mounts = self.files.mounts.lock().await;
        for peer in &mut peers {
            let Some(id) = peer["deviceId"].as_str().map(str::to_string) else { continue };
            if let Some(mount) = mounts.get(&id) {
                peer["driveLetter"] = serde_json::json!(mount.drive_letter);
            }
            if let Some(capabilities) = allowed.get(&id) {
                peer["allowedCapabilities"] = serde_json::json!(capabilities);
            }
        }
        peers
    }

    pub fn is_blocked(&self, id_or_ip: &str) -> bool {
        self.stores.blocklist.lock().is_ok_and(|b| b.is_blocked(id_or_ip))
    }

    pub(crate) async fn set_peer_name(&self, device_id: &str, name: &str) {
        if let Some(peer) = self.net.active_peers.write().await.get_mut(device_id) {
            peer.device_name = name.to_string();
        }
    }

    pub(crate) fn tls_acceptor(&self) -> TlsAcceptor {
        TlsAcceptor::from(self.net.server_config.clone())
    }

    pub(crate) fn tls_client_config(&self) -> Arc<ClientConfig> {
        self.net.client_config.clone()
    }

    pub(crate) fn fs_clients(&self) -> &tokio::sync::Mutex<HashMap<String, Arc<FsClient>>> {
        &self.files.fs_clients
    }

    pub(crate) fn tls_connector(&self) -> TlsConnector {
        TlsConnector::from(self.net.client_config.clone())
    }

    /// Address and pinned certificate fingerprint of a paired peer, for opening payload channels.
    pub(crate) async fn peer_endpoint(&self, device_id: &str) -> Option<(String, String)> {
        // Copied out so the peer table's lock is not held while waiting for the trust store's.
        let (ip, cert_der) = {
            let peers = self.net.active_peers.read().await;
            let peer = peers.get(device_id).filter(|p| p.trusted)?;
            (peer.ip.clone(), peer.cert_der.clone())
        };
        let store = self.stores.trust_store.read().await;
        let pinned = store
            .get(device_id)
            .map(|d| compute_cert_fingerprint(&d.cert_pem))
            .unwrap_or_else(|| hex::encode(sha2::Sha256::digest(&cert_der)));
        Some((ip, pinned))
    }

    pub(crate) async fn register_speedtest(&self, test_id: &str) -> mpsc::Receiver<LinkPacket> {
        let (tx, rx) = mpsc::channel(8);
        self.net.speedtest_waiters.lock().await.insert(test_id.to_string(), tx);
        rx
    }

    pub(crate) async fn unregister_speedtest(&self, test_id: &str) {
        self.net.speedtest_waiters.lock().await.remove(test_id);
    }

    pub(crate) async fn send_link_packet(&self, target_device_id: &str, packet: LinkPacket) -> Result<(), LinkError> {
        let tx = {
            let peers = self.net.active_peers.read().await;
            let peer = peers.get(target_device_id).ok_or_else(|| format!("Device {} is not connected", target_device_id))?;
            if !peer.trusted {
                return Err(format!("Device {} is not paired", target_device_id).into());
            }
            peer.tx.clone()
        };
        (tx.send(packet).await.map_err(|_| "Connection closed".to_string())).map_err(crate::error::LinkError::from)
    }

    /// Sends a plugin packet to a paired, connected peer.
    pub async fn send_packet(&self, target_device_id: &str, packet_type: &str, body: serde_json::Value) -> Result<(), LinkError> {
        self.send_link_packet(target_device_id, LinkPacket::new(packet_type, body)).await
    }

    /// Sends a packet the UI asked for (commands/packets.rs has checked its type against the UI's list).
    pub async fn send_ui_packet(&self, target_device_id: &str, packet_type: &str, body: serde_json::Value) -> Result<(), LinkError> {
        if packet_type.starts_with("link.walkietalkie.") {
            self.mark_session(target_device_id, WALKIE_SESSION).await;
        }
        self.send_packet(target_device_id, packet_type, body).await
    }

    // The identity handshake finishes some time after the TLS connection does, and only then does
    // the peer appear in active_peers, so callers wait for it (woken on every identification)
    // instead of assuming a fixed delay.
    async fn find_peer<F: Fn(&PeerSession) -> bool>(&self, matches: F) -> Option<String> {
        let deadline = tokio::time::Instant::now() + FIND_PEER_TIMEOUT;
        loop {
            // Registered before looking, so an identification landing in between is not missed.
            let changed = self.net.peers_changed.notified();
            tokio::pin!(changed);
            changed.as_mut().enable();
            if let Some(id) = self.net.active_peers.read().await.values().find(|p| matches(p)).map(|p| p.device_id.clone()) {
                return Some(id);
            }
            if tokio::time::timeout_at(deadline, changed).await.is_err() {
                return None;
            }
        }
    }
}

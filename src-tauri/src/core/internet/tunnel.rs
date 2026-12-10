// One WebRTC peer connection per paired device reached over the internet, carrying Link's control
// connection and, on request, each feature's own connections.
//
// The tunnel does not touch TLS or the protocol: each end hands a channel to an ordinary socket over the
// loopback interface and copies bytes between them. The control channel ("link") leads to Link's server,
// so pinning, identity checks and every packet handler work as on the LAN, and the session shows the peer
// at 127.0.0.1 (is_tunnel_addr). A feature asks DeviceManager::endpoint for the other device's service and
// gets a loopback forwarder (forward.rs) whose connections open channels named after that service.

use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use serde_json::json;
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{mpsc, watch};
use webrtc::data_channel::DataChannel;
use webrtc::peer_connection::{
    MediaEngine, PeerConnection, PeerConnectionBuilder, PeerConnectionEventHandler, RTCConfigurationBuilder, RTCIceGatheringState,
    RTCIceServer, RTCPeerConnectionState, RTCSessionDescription, Registry, SettingEngineBuilder,
};

use crate::core::transport::DeviceManager;

use super::forward::{self, pump, wait_open, OPEN_TIMEOUT};
use super::service::Service;
use super::STUN;

const GATHER_TIMEOUT: Duration = Duration::from_secs(4);
const ANSWER_TIMEOUT: Duration = Duration::from_secs(20);
// About one SCTP receive window: keeps a fast path full, while a bulk channel queues little ahead of the
// control channel that shares the association.
const SEND_BUFFER: usize = 1024 * 1024;
/// The control connection's channel; every other label names a Service.
const CONTROL_LABEL: &str = "link";

/// Sends a restart offer to the other device and waits for its answer.
type Signal = Arc<dyn Fn(String) -> Pin<Box<dyn Future<Output = Option<String>> + Send>> + Send + Sync>;

/// A device's open tunnel: the peer connection and the forwarders features asked for.
pub(crate) struct Tunnel {
    peer: Arc<dyn PeerConnection>,
    forwarders: std::sync::Mutex<HashMap<Service, (u16, tokio::task::AbortHandle)>>,
    gathered: tokio::sync::Mutex<mpsc::UnboundedReceiver<()>>,
    state: watch::Receiver<RTCPeerConnectionState>,
    signal: Signal,
    restarting: AtomicBool,
    // Whether this end offers restarts (the smaller device id). Two offers crossing would leave both ends
    // waiting for an answer; the other end only answers.
    offerer: bool,
}

impl Tunnel {
    /// Restarts ICE on this connection after a change of network, keeping its channels and the sessions in
    /// them; answers whether this end offered it. Only the offerer does: the other end's own network change
    /// shows here as a lost connection, which restarts it too (watch_connection). One that has not reconnected
    /// within OPEN_TIMEOUT closes the tunnel, and the usual redial takes over.
    pub(crate) async fn restart(&self) -> Result<bool, String> {
        if !self.offerer || self.restarting.swap(true, Ordering::SeqCst) {
            return Ok(false);
        }
        let restarted = tokio::time::timeout(OPEN_TIMEOUT, async {
            let mut gathered = self.gathered.lock().await;
            while gathered.try_recv().is_ok() {}
            self.peer.restart_ice().await.map_err(|e| e.to_string())?;
            let offer = self.peer.create_offer(None).await.map_err(|e| e.to_string())?;
            self.peer.set_local_description(offer).await.map_err(|e| e.to_string())?;
            let sdp = gathered_sdp(&self.peer, &mut gathered).await?;
            let answer = (self.signal)(sdp).await.ok_or("no answer to the restart")?;
            self.peer
                .set_remote_description(RTCSessionDescription::answer(answer).map_err(|e| e.to_string())?)
                .await
                .map_err(|e| e.to_string())?;
            let mut state = self.state.clone();
            state.wait_for(|s| *s == RTCPeerConnectionState::Connected).await.map_err(|e| e.to_string())?;
            Ok::<_, String>(())
        })
        .await
        .unwrap_or_else(|_| Err("the restart did not reconnect".to_string()));
        self.restarting.store(false, Ordering::SeqCst);
        if restarted.is_err() {
            let _ = self.peer.close().await;
        }
        restarted.map(|()| true)
    }

    /// Answers the other device's restart offer; returns the answer to send back.
    pub(crate) async fn answer_restart(&self, offer: String) -> Result<String, String> {
        let mut gathered = self.gathered.lock().await;
        while gathered.try_recv().is_ok() {}
        self.peer
            .set_remote_description(RTCSessionDescription::offer(offer).map_err(|e| e.to_string())?)
            .await
            .map_err(|e| e.to_string())?;
        let answer = self.peer.create_answer(None).await.map_err(|e| e.to_string())?;
        self.peer.set_local_description(answer).await.map_err(|e| e.to_string())?;
        gathered_sdp(&self.peer, &mut gathered).await
    }

    /// The loopback port that leads to `service` on the other device, opened on first use.
    pub(crate) async fn forwarder_port(&self, service: Service) -> Result<u16, String> {
        if let Some((port, _)) = self.forwarders.lock().map_err(|e| e.to_string())?.get(&service) {
            return Ok(*port);
        }
        let (port, task) = if service.is_datagram() {
            forward::datagram_forwarder(self.peer.clone(), service).await?
        } else {
            forward::forwarder(self.peer.clone(), service.label().to_string(), false).await?
        };
        let mut forwarders = self.forwarders.lock().map_err(|e| e.to_string())?;
        // Two first uses at once: keep the one that got in first.
        if let Some((existing, _)) = forwarders.get(&service) {
            task.abort();
            return Ok(*existing);
        }
        forwarders.insert(service, (port, task));
        Ok(port)
    }

    /// A loopback port for one connection to the other device's one-shot listener on `port`.
    pub(crate) async fn one_shot_port(&self, port: u16) -> Result<u16, String> {
        forward::forwarder(self.peer.clone(), forward::one_shot_label(port), true).await.map(|(port, _)| port)
    }

    #[cfg(test)]
    pub(crate) fn peer(&self) -> Arc<dyn PeerConnection> {
        self.peer.clone()
    }
}

impl Drop for Tunnel {
    fn drop(&mut self) {
        if let Ok(forwarders) = self.forwarders.lock() {
            forwarders.values().for_each(|(_, task)| task.abort());
        }
    }
}

struct Handler {
    gathered: mpsc::UnboundedSender<()>,
    channel: mpsc::UnboundedSender<Arc<dyn DataChannel>>,
    state: watch::Sender<RTCPeerConnectionState>,
}

#[async_trait::async_trait]
impl PeerConnectionEventHandler for Handler {
    async fn on_ice_gathering_state_change(&self, state: RTCIceGatheringState) {
        if state == RTCIceGatheringState::Complete {
            let _ = self.gathered.send(());
        }
    }

    async fn on_connection_state_change(&self, state: RTCPeerConnectionState) {
        log::debug!("[Internet] connection state: {}", state);
        self.state.send_replace(state);
    }

    async fn on_data_channel(&self, channel: Arc<dyn DataChannel>) {
        let _ = self.channel.send(channel);
    }
}

/// A new peer connection and what its handler reports.
struct Peer {
    peer: Arc<dyn PeerConnection>,
    gathered: mpsc::UnboundedReceiver<()>,
    channels: mpsc::UnboundedReceiver<Arc<dyn DataChannel>>,
    state: watch::Receiver<RTCPeerConnectionState>,
}

/// The addresses to bind, worked out again at each bind, so an ICE restart after a change of network
/// binds the address traffic leaves from now (internet_bind_addrs).
struct RoutedAddrs;

impl std::net::ToSocketAddrs for RoutedAddrs {
    type Iter = std::vec::IntoIter<std::net::SocketAddr>;
    fn to_socket_addrs(&self) -> std::io::Result<Self::Iter> {
        Ok(super::internet_bind_addrs().iter().filter_map(|a| a.parse().ok()).collect::<Vec<_>>().into_iter())
    }
}

async fn new_peer() -> Result<Peer, String> {
    let (gathered_tx, gathered_rx) = mpsc::unbounded_channel();
    let (channel_tx, channel_rx) = mpsc::unbounded_channel();
    let (state_tx, state_rx) = watch::channel(RTCPeerConnectionState::New);
    let config = RTCConfigurationBuilder::new()
        .with_ice_servers(vec![RTCIceServer { urls: vec![STUN.to_string()], ..Default::default() }])
        .build();
    let peer = PeerConnectionBuilder::new()
        .with_configuration(config)
        .with_media_engine(MediaEngine::default())
        .with_interceptor_registry(Registry::new())
        .with_handler(Arc::new(Handler { gathered: gathered_tx, channel: channel_tx, state: state_tx }))
        .with_runtime(webrtc::runtime::default_runtime().ok_or("no async runtime for WebRTC")?)
        // A restart binds new sockets, on the network the device is on now.
        .with_setting_engine(SettingEngineBuilder::new().with_discard_local_candidates_during_ice_restart(true).build())
        .with_udp_addrs(vec![RoutedAddrs])
        // Each channel holds at most this much unsent, so a slow path slows the sender instead of filling memory.
        .with_data_channel_send_buffer_limit(SEND_BUFFER)
        .build()
        .await
        .map_err(|e| e.to_string())?;
    Ok(Peer { peer: Arc::new(peer), gathered: gathered_rx, channels: channel_rx, state: state_rx })
}

/// Our local description once every candidate is in it (no trickle: one message each way).
async fn gathered_sdp(peer: &Arc<dyn PeerConnection>, gathered: &mut mpsc::UnboundedReceiver<()>) -> Result<String, String> {
    let _ = tokio::time::timeout(GATHER_TIMEOUT, gathered.recv()).await;
    Ok(peer.local_description().await.ok_or("no local description")?.sdp)
}

fn new_session_id() -> String {
    uuid::Uuid::new_v4().simple().to_string()
}

/// Sends an offer and waits for the answer: through the rendezvous service, or directly in tests.
type Exchange = Box<dyn FnOnce(String) -> Pin<Box<dyn Future<Output = Option<String>> + Send>> + Send>;

/// Sends `sdp` as a `kind` signal to rendezvous address `to` and waits for the answer.
async fn ask(manager: &DeviceManager, to: &str, kind: &str, sdp: String) -> Option<String> {
    let session = new_session_id();
    let (answer_tx, answer_rx) = tokio::sync::oneshot::channel();
    manager.net.internet.waiting.lock().ok()?.insert(session.clone(), answer_tx);
    let sent = manager.net.internet.send(to, json!({ "kind": kind, "session": session, "sdp": sdp }));
    let answer = if sent { tokio::time::timeout(ANSWER_TIMEOUT, answer_rx).await.ok().and_then(Result::ok) } else { None };
    manager.net.internet.waiting.lock().map(|mut w| w.remove(&session)).ok();
    answer
}

/// Restart offers through the rendezvous service, to the device at `to`.
fn rendezvous_signal(manager: &Arc<DeviceManager>, to: &str) -> Signal {
    let (manager, to) = (Arc::downgrade(manager), to.to_string());
    Arc::new(move |sdp| {
        let (manager, to) = (manager.clone(), to.clone());
        Box::pin(async move { ask(&*manager.upgrade()?, &to, "restart", sdp).await })
    })
}

/// Offers a tunnel to paired `device_id` at rendezvous address `to`; returns once the control connection is up.
pub(super) async fn dial(manager: &Arc<DeviceManager>, device_id: &str, to: &str) -> Result<(), String> {
    let (asker, to2) = (manager.clone(), to.to_string());
    let exchange: Exchange = Box::new(move |sdp| Box::pin(async move { ask(&asker, &to2, "offer", sdp).await }));
    dial_with(manager, device_id, exchange, rendezvous_signal(manager, to)).await
}

async fn dial_with(manager: &Arc<DeviceManager>, device_id: &str, exchange: Exchange, signal: Signal) -> Result<(), String> {
    let Peer { peer, mut gathered, channels, state } = new_peer().await?;
    let opened = async {
        let channel = peer.create_data_channel(CONTROL_LABEL, None).await.map_err(|e| e.to_string())?;
        let offer = peer.create_offer(None).await.map_err(|e| e.to_string())?;
        peer.set_local_description(offer).await.map_err(|e| e.to_string())?;
        let sdp = gathered_sdp(&peer, &mut gathered).await?;
        let answer = exchange(sdp).await.ok_or("no answer")?;
        peer.set_remote_description(RTCSessionDescription::answer(answer).map_err(|e| e.to_string())?)
            .await
            .map_err(|e| e.to_string())?;
        wait_open(&channel).await?;

        // Link's transport dials a loopback port that leads into the channel.
        let listener = TcpListener::bind("127.0.0.1:0").await.map_err(|e| e.to_string())?;
        let port = listener.local_addr().map_err(|e| e.to_string())?.port();
        let dialer = {
            let manager = manager.clone();
            tokio::spawn(async move { manager.connect_to("127.0.0.1", port).await })
        };
        let (socket, _) = tokio::time::timeout(Duration::from_secs(5), listener.accept())
            .await
            .map_err(|_| "the transport did not connect to the tunnel")?
            .map_err(|e| e.to_string())?;
        drop(listener);
        let control = tokio::spawn(pump(socket, channel, true));
        dialer.await.map_err(|e| e.to_string())?.map_err(|e| e.to_string())?;
        Ok::<_, String>(control)
    }
    .await;
    match opened {
        Ok(control) => {
            log::info!("[Internet] direct connection open");
            let offerer = manager.identity.device_id.as_str() < device_id;
            let tunnel = Tunnel { peer, forwarders: Default::default(), gathered: gathered.into(), state, signal, restarting: AtomicBool::new(false), offerer };
            hold(manager.clone(), device_id.to_string(), tunnel, channels, control);
            Ok(())
        }
        Err(e) => {
            let _ = peer.close().await;
            Err(e)
        }
    }
}

/// Answers an offer from a paired device through the rendezvous service.
pub(super) async fn answer(manager: Arc<DeviceManager>, from: String, device_id: String, session: String, offer: String) {
    let (to, signal) = (manager.clone(), rendezvous_signal(&manager, &from));
    let reply: Box<dyn FnOnce(String) -> bool + Send> =
        Box::new(move |sdp| to.net.internet.send(&from, json!({ "kind": "answer", "session": session, "sdp": sdp })));
    if let Err(e) = answer_with(manager, device_id.clone(), offer, reply, signal).await {
        log::info!("[Internet] could not answer {}: {}", device_id, e);
    }
}

/// Answers `offer` from paired `device_id`, handing the answer to `reply`; once the control channel opens,
/// connects it to this device's Link server and keeps the tunnel.
async fn answer_with(manager: Arc<DeviceManager>, device_id: String, offer: String, reply: Box<dyn FnOnce(String) -> bool + Send>, signal: Signal) -> Result<(), String> {
    let Peer { peer, mut gathered, mut channels, state } = new_peer().await?;
    let opened = async {
        peer.set_remote_description(RTCSessionDescription::offer(offer).map_err(|e| e.to_string())?)
            .await
            .map_err(|e| e.to_string())?;
        let answer = peer.create_answer(None).await.map_err(|e| e.to_string())?;
        peer.set_local_description(answer).await.map_err(|e| e.to_string())?;
        let sdp = gathered_sdp(&peer, &mut gathered).await?;
        if !reply(sdp) {
            return Err("not connected to the rendezvous service".to_string());
        }
        // The dialler's first channel is the control connection.
        let channel = tokio::time::timeout(OPEN_TIMEOUT, channels.recv()).await.ok().flatten().ok_or("no direct path to the device")?;
        if channel.label().await.map_err(|e| e.to_string())? != CONTROL_LABEL {
            return Err("the first channel was not the control connection".to_string());
        }
        wait_open(&channel).await?;
        let socket = TcpStream::connect(("127.0.0.1", manager.net.internet.local_port(None))).await.map_err(|e| e.to_string())?;
        Ok::<_, String>(tokio::spawn(pump(socket, channel, false)))
    }
    .await;
    match opened {
        Ok(control) => {
            log::info!("[Internet] direct connection from {} open", device_id);
            let offerer = manager.identity.device_id < device_id;
            let tunnel = Tunnel { peer, forwarders: Default::default(), gathered: gathered.into(), state, signal, restarting: AtomicBool::new(false), offerer };
            hold(manager, device_id, tunnel, channels, control);
            Ok(())
        }
        Err(e) => {
            let _ = peer.close().await;
            Err(e)
        }
    }
}

/// Registers the tunnel, serves the channels the other end opens, and closes it all when the control
/// connection ends.
fn hold(manager: Arc<DeviceManager>, device_id: String, tunnel: Tunnel, channels: mpsc::UnboundedReceiver<Arc<dyn DataChannel>>, control: tokio::task::JoinHandle<()>) {
    let (peer, tunnel) = (tunnel.peer.clone(), Arc::new(tunnel));
    if let Ok(mut tunnels) = manager.net.internet.tunnels.lock() {
        tunnels.entry(device_id.clone()).or_default().push(tunnel.clone());
    }
    let router = tokio::spawn(forward::serve_incoming(manager.clone(), channels));
    let watcher = tokio::spawn(watch_connection(Arc::downgrade(&tunnel)));
    tokio::spawn(async move {
        let _ = control.await;
        router.abort();
        watcher.abort();
        if let Ok(mut tunnels) = manager.net.internet.tunnels.lock()
            && let Some(open) = tunnels.get_mut(&device_id)
        {
            open.retain(|t| !Arc::ptr_eq(t, &tunnel));
            if open.is_empty() {
                tunnels.remove(&device_id);
            }
        }
        drop(tunnel);
        let _ = peer.close().await;
        log::info!("[Internet] connection with {} closed", device_id);
    });
}

/// On the offering end, restarts ICE when the path is lost (the other device changed network).
async fn watch_connection(tunnel: std::sync::Weak<Tunnel>) {
    let Some(mut state) = tunnel.upgrade().filter(|t| t.offerer).map(|t| t.state.clone()) else { return };
    while state.changed().await.is_ok() {
        let lost = matches!(*state.borrow(), RTCPeerConnectionState::Disconnected | RTCPeerConnectionState::Failed);
        if lost && let Some(tunnel) = tunnel.upgrade()
            && let Err(e) = tunnel.restart().await {
                log::info!("[Internet] restart after a lost path failed: {}", e);
            }
    }
}

/// Links `a` to `b` in this process, the SDP passed directly instead of through the rendezvous service.
#[cfg(test)]
pub(crate) async fn link_in_process(a: &Arc<DeviceManager>, b: &Arc<DeviceManager>) -> Result<(), String> {
    let (a_id, b_id) = (a.identity.device_id.clone(), b.identity.device_id.clone());
    let (to_a, to_b) = (direct_signal(a, &b_id), direct_signal(b, &a_id));
    let b = b.clone();
    let exchange: Exchange = Box::new(move |offer| {
        Box::pin(async move {
            let (tx, rx) = tokio::sync::oneshot::channel();
            let reply: Box<dyn FnOnce(String) -> bool + Send> = Box::new(move |sdp| tx.send(sdp).is_ok());
            tokio::spawn(async move {
                if let Err(e) = answer_with(b, a_id, offer, reply, to_a).await {
                    log::warn!("in-process answer failed: {e}");
                }
            });
            rx.await.ok()
        })
    });
    dial_with(a, &b_id, exchange, to_b).await
}

/// Restart offers handed straight to `to`'s tunnel with `from`.
#[cfg(test)]
fn direct_signal(to: &Arc<DeviceManager>, from: &str) -> Signal {
    let (to, from) = (Arc::downgrade(to), from.to_string());
    Arc::new(move |sdp| {
        let (to, from) = (to.clone(), from.clone());
        Box::pin(async move {
            let tunnel = to.upgrade()?.net.internet.tunnel(&from)?;
            tunnel.answer_restart(sdp).await.ok()
        })
    })
}

/// Restarts ICE on the tunnel to `device_id`, as a change of network does.
#[cfg(test)]
pub(crate) async fn restart_tunnel_for_test(manager: &DeviceManager, device_id: &str) -> Result<bool, String> {
    let tunnel = manager.net.internet.tunnel(device_id).ok_or("no tunnel")?;
    tunnel.restart().await
}

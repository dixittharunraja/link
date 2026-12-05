// A WebRTC data channel carrying one Link connection between two paired devices over the internet.
//
// The tunnel does not touch TLS or the protocol: each end hands the channel to Link's ordinary
// transport over the loopback interface. The dialling end listens on a free loopback port and has
// connect_to() dial it; the answering end connects to its own Link server on 127.0.0.1. Bytes are
// then copied between that socket and the channel. So pinning, identity checks and every packet
// handler work as on the LAN, and the session shows the peer at 127.0.0.1 (is_tunnel_addr).

use std::sync::Arc;
use std::time::Duration;

use bytes::BytesMut;
use serde_json::json;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::mpsc;
use webrtc::data_channel::{DataChannel, DataChannelEvent};
use webrtc::peer_connection::{
    MediaEngine, PeerConnection, PeerConnectionBuilder, PeerConnectionEventHandler, RTCConfigurationBuilder, RTCIceGatheringState,
    RTCIceServer, RTCPeerConnectionState, RTCSessionDescription, Registry,
};

use crate::core::transport::{DeviceManager, LINK_PORT};

use super::STUN;
const GATHER_TIMEOUT: Duration = Duration::from_secs(4);
const ANSWER_TIMEOUT: Duration = Duration::from_secs(20);
// Long enough for ICE to try every pair of addresses before giving up.
const OPEN_TIMEOUT: Duration = Duration::from_secs(20);
// Under the data channel's message limit, and a few TLS records' worth.
const CHUNK: usize = 16 * 1024;

struct Handler {
    gathered: mpsc::UnboundedSender<()>,
    channel: mpsc::UnboundedSender<Arc<dyn DataChannel>>,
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
    }

    async fn on_data_channel(&self, channel: Arc<dyn DataChannel>) {
        let _ = self.channel.send(channel);
    }
}

type Peer = (Arc<dyn PeerConnection>, mpsc::UnboundedReceiver<()>, mpsc::UnboundedReceiver<Arc<dyn DataChannel>>);

async fn new_peer() -> Result<Peer, String> {
    let (gathered_tx, gathered_rx) = mpsc::unbounded_channel();
    let (channel_tx, channel_rx) = mpsc::unbounded_channel();
    let config = RTCConfigurationBuilder::new()
        .with_ice_servers(vec![RTCIceServer { urls: vec![STUN.to_string()], ..Default::default() }])
        .build();
    let peer = PeerConnectionBuilder::new()
        .with_configuration(config)
        .with_media_engine(MediaEngine::default())
        .with_interceptor_registry(Registry::new())
        .with_handler(Arc::new(Handler { gathered: gathered_tx, channel: channel_tx }))
        .with_runtime(webrtc::runtime::default_runtime().ok_or("no async runtime for WebRTC")?)
        // IPv6 first-class: on most mobile networks it reaches the other end with no NAT in the way.
        .with_udp_addrs(vec!["0.0.0.0:0".to_string(), "[::]:0".to_string()])
        .build()
        .await
        .map_err(|e| e.to_string())?;
    Ok((Arc::new(peer), gathered_rx, channel_rx))
}

/// Our local description once every candidate is in it (no trickle: one message each way).
async fn gathered_sdp(peer: &Arc<dyn PeerConnection>, gathered: &mut mpsc::UnboundedReceiver<()>) -> Result<String, String> {
    let _ = tokio::time::timeout(GATHER_TIMEOUT, gathered.recv()).await;
    Ok(peer.local_description().await.ok_or("no local description")?.sdp)
}

fn new_session_id() -> String {
    uuid::Uuid::new_v4().simple().to_string()
}

/// Offers a tunnel to the paired device at rendezvous address `to` and, once open, connects through it.
pub(super) async fn dial(manager: &Arc<DeviceManager>, to: &str) -> Result<(), String> {
    let (peer, mut gathered, _) = new_peer().await?;
    let result = async {
        let channel = peer.create_data_channel("link", None).await.map_err(|e| e.to_string())?;
        let offer = peer.create_offer(None).await.map_err(|e| e.to_string())?;
        peer.set_local_description(offer).await.map_err(|e| e.to_string())?;
        let sdp = gathered_sdp(&peer, &mut gathered).await?;

        let session = new_session_id();
        let (answer_tx, answer_rx) = tokio::sync::oneshot::channel();
        manager.net.internet.waiting.lock().map_err(|e| e.to_string())?.insert(session.clone(), answer_tx);
        let sent = manager.net.internet.send(to, json!({ "kind": "offer", "session": session, "sdp": sdp }));
        let answer = if sent { tokio::time::timeout(ANSWER_TIMEOUT, answer_rx).await.ok().and_then(Result::ok) } else { None };
        manager.net.internet.waiting.lock().map(|mut w| w.remove(&session)).ok();
        let answer = answer.ok_or("no answer")?;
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
        let pump = tokio::spawn(pump(socket, channel.clone()));
        dialer.await.map_err(|e| e.to_string())?.map_err(|e| e.to_string())?;
        log::info!("[Internet] direct connection open");
        let _ = pump.await;
        Ok(())
    }
    .await;
    let _ = peer.close().await;
    result
}

/// Answers an offer from a paired device and, once the channel opens, hands it to this device's Link server.
pub(super) async fn answer(manager: Arc<DeviceManager>, from: String, device_id: String, session: String, offer: String) {
    let result = async {
        let (peer, mut gathered, mut channels) = new_peer().await?;
        let inner = async {
            peer.set_remote_description(RTCSessionDescription::offer(offer).map_err(|e| e.to_string())?)
                .await
                .map_err(|e| e.to_string())?;
            let answer = peer.create_answer(None).await.map_err(|e| e.to_string())?;
            peer.set_local_description(answer).await.map_err(|e| e.to_string())?;
            let sdp = gathered_sdp(&peer, &mut gathered).await?;
            if !manager.net.internet.send(&from, json!({ "kind": "answer", "session": session, "sdp": sdp })) {
                return Err("not connected to the rendezvous service".to_string());
            }
            let channel = tokio::time::timeout(OPEN_TIMEOUT, channels.recv()).await.ok().flatten().ok_or("no direct path to the device")?;
            wait_open(&channel).await?;
            let socket = TcpStream::connect(("127.0.0.1", LINK_PORT)).await.map_err(|e| e.to_string())?;
            log::info!("[Internet] direct connection from {} open", device_id);
            pump(socket, channel).await;
            Ok::<(), String>(())
        }
        .await;
        let _ = peer.close().await;
        inner
    }
    .await;
    if let Err(e) = result {
        log::info!("[Internet] could not answer {}: {}", device_id, e);
    }
}

async fn wait_open(channel: &Arc<dyn DataChannel>) -> Result<(), String> {
    let open = async {
        while let Some(event) = channel.poll().await {
            match event {
                DataChannelEvent::OnOpen => return Ok(()),
                DataChannelEvent::OnClose => break,
                _ => {}
            }
        }
        Err("the channel closed before it opened".to_string())
    };
    tokio::time::timeout(OPEN_TIMEOUT, open).await.map_err(|_| "no direct path to the device".to_string())?
}

/// Copies bytes both ways between the loopback socket and the channel until either side ends.
async fn pump(socket: TcpStream, channel: Arc<dyn DataChannel>) {
    let _ = socket.set_nodelay(true);
    let (mut read, mut write) = socket.into_split();
    let outbound = {
        let channel = channel.clone();
        async move {
            let mut buf = vec![0u8; CHUNK];
            loop {
                let n = match read.read(&mut buf).await {
                    Ok(0) | Err(_) => break,
                    Ok(n) => n,
                };
                if channel.writable().await.is_err() || channel.send(BytesMut::from(&buf[..n])).await.is_err() {
                    break;
                }
            }
        }
    };
    let inbound = async {
        while let Some(event) = channel.poll().await {
            match event {
                DataChannelEvent::OnMessage(msg) => {
                    if write.write_all(&msg.data).await.is_err() {
                        break;
                    }
                }
                DataChannelEvent::OnClose => break,
                _ => {}
            }
        }
        let _ = write.shutdown().await;
    };
    tokio::select! {
        _ = outbound => {}
        _ = inbound => {}
    }
    let _ = channel.close().await;
}

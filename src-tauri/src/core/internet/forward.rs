// Moving a feature's connections through a tunnel: loopback forwarders on the side that uses a service,
// and on the other side, channels routed to the service they name. A label that names no service is
// closed unanswered.

use std::sync::Arc;
use std::time::Duration;

use bytes::BytesMut;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream, UdpSocket};
use tokio::sync::mpsc;
use webrtc::data_channel::{DataChannel, DataChannelEvent, RTCDataChannelInit};
use webrtc::peer_connection::PeerConnection;

use crate::core::transport::DeviceManager;

use super::service::Service;

// Long enough for ICE to try every pair of addresses before giving up.
pub(super) const OPEN_TIMEOUT: Duration = Duration::from_secs(20);
// Under the data channel's message limit, and a few TLS records' worth.
const CHUNK: usize = 16 * 1024;
// The largest datagram a service sends (an Opus audio frame or an input line is far smaller).
const DATAGRAM_MAX: usize = 2048;
// The most a closing channel waits for the other end to take what it still queues (1 MiB on a slow uplink).
const DRAIN_TIMEOUT: Duration = Duration::from_secs(30);

/// The label of the channel to a one-shot listener on `port` (a transfer's or the speed test's payload).
pub(super) fn one_shot_label(port: u16) -> String {
    format!("o:{port}")
}

/// Listens on a free loopback port; each connection to it opens a channel labelled `label` to the other
/// device. A `once` forwarder takes one connection, within OPEN_TIMEOUT, and stops listening.
pub(super) async fn forwarder(peer: Arc<dyn PeerConnection>, label: String, once: bool) -> Result<(u16, tokio::task::AbortHandle), String> {
    let listener = TcpListener::bind("127.0.0.1:0").await.map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let task = tokio::spawn(async move {
        loop {
            let accepted = if once { tokio::time::timeout(OPEN_TIMEOUT, listener.accept()).await.ok() } else { Some(listener.accept().await) };
            let Some(Ok((socket, _))) = accepted else { break };
            let (peer, label) = (peer.clone(), label.clone());
            tokio::spawn(async move {
                let channel = match peer.create_data_channel(&label, None).await {
                    Ok(channel) => channel,
                    Err(e) => return log::warn!("[Internet] could not open a {} channel: {}", label, e),
                };
                match wait_open(&channel).await {
                    Ok(()) => pump(socket, channel, true).await,
                    Err(e) => log::warn!("[Internet] {} channel did not open: {}", label, e),
                }
            });
            if once {
                break;
            }
        }
    });
    Ok((port, task.abort_handle()))
}

/// A loopback UDP port whose datagrams go to `service` on the other device in an unordered channel that never
/// retransmits (a late input or audio packet is worth nothing); replies go back to whoever sent last. The
/// channel opens on the first datagram, and again on the next one after it closes.
pub(super) async fn datagram_forwarder(peer: Arc<dyn PeerConnection>, service: Service) -> Result<(u16, tokio::task::AbortHandle), String> {
    let socket = UdpSocket::bind("127.0.0.1:0").await.map_err(|e| e.to_string())?;
    let port = socket.local_addr().map_err(|e| e.to_string())?.port();
    let task = tokio::spawn(async move {
        let mut buf = vec![0u8; DATAGRAM_MAX];
        while let Ok((n, from)) = socket.recv_from(&mut buf).await {
            let init = RTCDataChannelInit { ordered: false, max_retransmits: Some(0), ..Default::default() };
            let channel = match peer.create_data_channel(service.label(), Some(init)).await {
                Ok(channel) => channel,
                Err(e) => return log::warn!("[Internet] could not open a {} channel: {}", service.label(), e),
            };
            if let Err(e) = wait_open(&channel).await {
                log::warn!("[Internet] {} channel did not open: {}", service.label(), e);
                continue;
            }
            if channel.send(BytesMut::from(&buf[..n])).await.is_ok() {
                pump_datagrams(&socket, channel, Some(from), true).await;
            }
        }
    });
    Ok((port, task.abort_handle()))
}

/// Copies datagrams both ways between `socket` and the channel until the channel closes. Replies go to
/// `to`, which follows the latest sender when `follow` is set.
async fn pump_datagrams(socket: &UdpSocket, channel: Arc<dyn DataChannel>, mut to: Option<std::net::SocketAddr>, follow: bool) {
    let mut buf = vec![0u8; DATAGRAM_MAX];
    loop {
        tokio::select! {
            got = socket.recv_from(&mut buf) => {
                let Ok((n, from)) = got else { break };
                if follow {
                    to = Some(from);
                }
                // A full channel drops the datagram, as a busy network would.
                let _ = channel.try_send(BytesMut::from(&buf[..n])).await;
            }
            event = channel.poll() => match event {
                Some(DataChannelEvent::OnMessage(msg)) => {
                    if let Some(to) = to {
                        let _ = socket.send_to(&msg.data, to).await;
                    }
                }
                Some(DataChannelEvent::OnClose) | None => break,
                _ => {}
            },
        }
    }
    let _ = channel.close().await;
}

/// Serves the channels the other end opens after the control connection: each goes to this device's own
/// service it names, or to a one-shot listener this device offers right now; anything else is closed.
pub(super) async fn serve_incoming(manager: Arc<DeviceManager>, mut channels: mpsc::UnboundedReceiver<Arc<dyn DataChannel>>) {
    while let Some(channel) = channels.recv().await {
        let manager = manager.clone();
        tokio::spawn(async move {
            let label = channel.label().await.unwrap_or_default();
            let internet = &manager.net.internet;
            let port = match Service::from_label(&label) {
                Some(service) if service.is_datagram() => {
                    let to = std::net::SocketAddr::from(([127, 0, 0, 1], internet.local_port(Some(service))));
                    let Ok(socket) = UdpSocket::bind("127.0.0.1:0").await else { return };
                    if wait_open(&channel).await.is_ok() {
                        pump_datagrams(&socket, channel, Some(to), false).await;
                    }
                    return;
                }
                Some(service) => Some(internet.local_port(Some(service))),
                None => label.strip_prefix("o:").and_then(|p| p.parse().ok()).filter(|p| internet.offers_one_shot(*p)),
            };
            let Some(port) = port else {
                log::warn!("[Internet] closed a channel for an unknown service: {:?}", label);
                let _ = channel.close().await;
                return;
            };
            if wait_open(&channel).await.is_err() {
                return;
            }
            match TcpStream::connect(("127.0.0.1", port)).await {
                Ok(socket) => pump(socket, channel, false).await,
                Err(e) => {
                    log::info!("[Internet] {} is not running here: {}", label, e);
                    let _ = channel.close().await;
                }
            }
        });
    }
}

pub(super) async fn wait_open(channel: &Arc<dyn DataChannel>) -> Result<(), String> {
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

/// Copies bytes both ways between the loopback socket and the channel until both are done.
///
/// Only the answering end (`opened_here` false) closes the channel. A closed channel's stream id is free for
/// a new channel on the opening end, and a close from both ends let the late one land on that new channel;
/// so the opening end marks the end of its bytes with an empty message instead, and the answering end closes
/// once its own socket is done too.
pub(super) async fn pump(socket: TcpStream, channel: Arc<dyn DataChannel>, opened_here: bool) {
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
                    return;
                }
            }
            if opened_here {
                let _ = channel.send(BytesMut::new()).await;
            } else {
                // Closing drops what the channel still queues: the tail of a download would never arrive.
                drained(channel.as_ref()).await;
                let _ = channel.close().await;
            }
        }
    };
    let inbound = async {
        while let Some(event) = channel.poll().await {
            match event {
                DataChannelEvent::OnMessage(msg) if msg.data.is_empty() => break,
                DataChannelEvent::OnMessage(msg) => {
                    if write.write_all(&msg.data).await.is_err() {
                        break;
                    }
                }
                DataChannelEvent::OnClose => return true,
                _ => {}
            }
        }
        let _ = write.shutdown().await;
        false
    };
    tokio::pin!(outbound, inbound);
    // The channel closing ends both directions; the end of the bytes one way leaves the other way running.
    tokio::select! {
        closed = &mut inbound => if !closed { outbound.await },
        () = &mut outbound => {
            if opened_here {
                // Wait for the answering end to finish and close.
                let _ = inbound.await;
            }
        }
    }
}

/// Waits until the other end has every byte sent on `channel`, or DRAIN_TIMEOUT passes.
async fn drained(channel: &dyn DataChannel) {
    let deadline = tokio::time::Instant::now() + DRAIN_TIMEOUT;
    while channel.outstanding_bytes().await.is_ok_and(|n| n > 0) && tokio::time::Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

/// Opens a channel with any label to `device_id` and reports whether the other end closed it within 3 s.
#[cfg(test)]
pub(crate) async fn open_raw_channel_for_test(manager: &DeviceManager, device_id: &str, label: &str) -> bool {
    let Some(tunnel) = manager.net.internet.tunnel(device_id) else { return false };
    let Ok(channel) = tunnel.peer().create_data_channel(label, None).await else { return false };
    let closed = async {
        while let Some(event) = channel.poll().await {
            if matches!(event, DataChannelEvent::OnClose) {
                return true;
            }
        }
        true
    };
    tokio::time::timeout(Duration::from_secs(3), closed).await.unwrap_or(false)
}

/// Ends the tunnel to `device_id` as a lost connection would.
#[cfg(test)]
pub(crate) async fn close_tunnel_for_test(manager: &DeviceManager, device_id: &str) {
    let tunnel = manager.net.internet.tunnel(device_id);
    if let Some(tunnel) = tunnel {
        let _ = tunnel.peer().close().await;
    }
}

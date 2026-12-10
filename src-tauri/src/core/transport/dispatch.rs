// What arrives on a control connection, by packet type. The protocol's own packets (identity,
// heartbeat, pairing, pool, file share, speed test) are handled here; everything else is a plugin
// packet, taken only from a paired connection and handed to the permission-checked registry in
// core/handlers/ (anything it does not consume goes to the UI).

use std::sync::atomic::Ordering;
use std::sync::Arc;

use sha2::Digest;
use tokio::sync::mpsc;

use super::tls::der_to_pem;
use super::{string_list, DeviceManager, Link, PeerSession, SPAWNED_PACKETS, STALE_AFTER_MS};
use crate::core::identity::compute_cert_fingerprint;
use crate::core::packet::{LinkPacket, PACKET_TYPE_HEARTBEAT, PACKET_TYPE_IDENTITY, PACKET_TYPE_PAIR};
use crate::core::pairing::{PAIR_ERROR_VERSION, PAIR_VERSION_MISMATCH_MESSAGE};
use crate::core::{share, speedtest};

impl DeviceManager {
    pub(super) async fn process_incoming_packet(
        self: &Arc<Self>,
        pkt: &LinkPacket,
        remote_ip: &str,
        peer_cert: Option<&[u8]>,
        tx: &mpsc::Sender<LinkPacket>,
        peer_dev_id: &mut Option<String>,
        link: &Link,
    ) {
        match pkt.packet_type.as_str() {
            PACKET_TYPE_IDENTITY => {
                if let (Some(dev_id), Some(name)) = (
                    pkt.body.get("deviceId").and_then(|v| v.as_str()),
                    pkt.body.get("deviceName").and_then(|v| v.as_str()).map(|n| crate::core::identity::received_device_name(n).unwrap_or_else(|| "Unknown device".into())),
                ) {
                    let name = name.as_str();
                    // The id keys the trust store, the permissions file and file names: a malformed one ends it.
                    if !crate::core::identity::is_valid_device_id(dev_id) {
                        log::warn!("{} sent a malformed device id; dropping the connection", remote_ip);
                        link.shutdown.notify_one();
                        return;
                    }
                    // One connection is one device. A second identity naming another device would rebind this
                    // socket and leave the first device's session behind, so the connection is dropped instead.
                    if peer_dev_id.as_deref().is_some_and(|known| known != dev_id) {
                        log::warn!("{} at {} sent a second identity ({}); dropping the connection", peer_dev_id.as_deref().unwrap_or("?"), remote_ip, dev_id);
                        link.shutdown.notify_one();
                        return;
                    }
                    let dev_type = pkt.body.get("deviceType").and_then(|v| v.as_str()).unwrap_or("phone").to_string();
                    // The peer is the certificate it presented in the TLS handshake. Both apps always
                    // present one (as client too), so a connection without it is not a Link device.
                    let Some(cert_der) = peer_cert.map(<[u8]>::to_vec) else {
                        log::warn!("{} at {} presented no certificate; dropping it", dev_id, remote_ip);
                        link.shutdown.notify_one();
                        return;
                    };
                    let cert_pem = der_to_pem(&cert_der);

                    if self.is_blocked(dev_id) || self.is_blocked(remote_ip) {
                        // Nothing will ever be accepted on it, so it is not left holding a socket.
                        link.shutdown.notify_one();
                        return;
                    }
                    // A paired device is recognised by its pinned certificate, not by the id it
                    // claims: anyone can send an id.
                    let (is_trusted, pinned_matches) = {
                        let store = self.stores.trust_store.read().await;
                        let paired = store.is_paired(dev_id);
                        let matches = store.get(dev_id).is_none_or(|d| compute_cert_fingerprint(&d.cert_pem) == hex::encode(sha2::Sha256::digest(&cert_der)));
                        (paired, matches)
                    };
                    if !pinned_matches {
                        log::warn!("{} at {} presented a certificate that differs from the one it was paired with; refusing it", dev_id, remote_ip);
                        crate::core::events::emit("trust-mismatch", serde_json::json!({ "deviceId": dev_id }));
                        link.shutdown.notify_one();
                        return;
                    }

                    *peer_dev_id = Some(dev_id.to_string());
                    let _ = link.peer.set(dev_id.to_string());

                    // The address this peer can be reached at through Tailscale: the one it dialled or
                    // was dialled from if that is a tailnet address, else the one it advertises.
                    let peer_tailscale_ip = Some(remote_ip.to_string())
                        .filter(|ip| crate::core::identity::is_tailscale_addr(ip))
                        .or_else(|| pkt.body.get("tailscaleIp").and_then(|v| v.as_str()).filter(|ip| crate::core::identity::is_tailscale_addr(ip)).map(str::to_string));
                    if let Some(ip) = peer_tailscale_ip.as_deref().filter(|_| is_trusted) {
                        self.stores.trust_store.write().await.set_tailscale_ip(dev_id, ip);
                    }
                    // Remembered for the paired list; only a short plain word is taken from the wire.
                    // A type it reports that is new here is passed on, so every member shows the same icon for it.
                    let type_learned = is_trusted
                        && crate::core::trust::TrustStore::valid_device_type(&dev_type)
                        && self.stores.trust_store.write().await.set_device_type(dev_id, &dev_type);

                    let mut session = PeerSession {
                        device_id: dev_id.to_string(),
                        device_name: name.to_string(),
                        device_type: dev_type.clone(),
                        ip: remote_ip.to_string(),
                        cert_pem: cert_pem.clone(),
                        cert_der,
                        trusted: is_trusted,
                        incoming_capabilities: string_list(pkt.body.get("incomingCapabilities")),
                        outgoing_capabilities: string_list(pkt.body.get("outgoingCapabilities")),
                        tx: tx.clone(),
                        incoming_pairing: None,
                        outgoing_pairing: None,
                        notified_not_paired: false,
                        last_rx: link.last_rx.clone(),
                        shutdown: link.shutdown.clone(),
                        busy: link.busy.clone(),
                        input_token: crate::core::input_relay::new_input_token(),
                        peer_input_token: None,
                        tailscale_ip: peer_tailscale_ip.clone(),
                    };

                    let connected = session.to_json();
                    let mut peers = self.net.active_peers.write().await;
                    if let Some(existing) = peers.get(dev_id).filter(|e| !e.tx.same_channel(tx)) {
                        // Both devices dialled each other at once. Each side applies the same rule, so
                        // both keep the same connection: the one the smaller device id dialled. Without
                        // it a side can end up holding a connection the other has already dropped.
                        let stale = chrono::Utc::now().timestamp_millis() - existing.last_rx.load(Ordering::Relaxed) > STALE_AFTER_MS;
                        let keep_new = self.identity.device_id.as_str() < dev_id;
                        // A LAN connection always beats one through Tailscale, so coming home leaves the
                        // data-using remote link; between two of the same kind the id rule decides.
                        let existing_remote = crate::core::identity::is_remote_addr(&existing.ip);
                        let new_remote = crate::core::identity::is_remote_addr(remote_ip);
                        let replace = if existing_remote != new_remote { existing_remote } else { link.outbound == keep_new };
                        if stale || replace {
                            log::info!("Replacing the connection to {} (stale: {}, new one dialled by us: {})", dev_id, stale, link.outbound);
                            // A pair request in flight must survive the swap.
                            session.incoming_pairing = existing.incoming_pairing.clone();
                            session.outgoing_pairing = existing.outgoing_pairing.clone();
                            // The token the peer issued stays usable until it sends a new one. This side's
                            // own token is NOT carried over: every connection gets a fresh one (pushed by
                            // initial_sync), so a peer that restarted and numbers its datagrams from 1
                            // again never meets a replay record of the old session (core/input_crypto.rs).
                            session.peer_input_token = existing.peer_input_token.clone();
                            existing.shutdown.notify_one();
                        } else {
                            log::info!("Dropping a duplicate connection to {} (new one dialled by us: {})", dev_id, link.outbound);
                            link.shutdown.notify_one();
                            return;
                        }
                    }
                    log::info!("Connected to {} ({}) at {}, dialled by us: {}, paired: {}", name, dev_id, remote_ip, link.outbound, is_trusted);
                    // The peer may have missed the last pairing step on the old connection: the request
                    // before its nonce came, the reveal after. The peer answers a repeat without spending
                    // anything again (IncomingPair::is_same_request) and ignores a second reveal.
                    let resend_pairing = session.outgoing_pairing.as_ref().map(|o| o.reveal_body().unwrap_or_else(|| o.resend_body()));
                    peers.insert(dev_id.to_string(), session);
                    // Nothing below may wait while every other connection is locked out.
                    drop(peers);
                    self.net.peers_changed.notify_waiters();
                    // A new connection has a new input token (core/input_relay.rs).
                    self.net.input_relay.input_tokens_changed();
                    if let Some(body) = resend_pairing {
                        let _ = tx.send(LinkPacket::new(PACKET_TYPE_PAIR, body)).await;
                    }

                    crate::core::events::emit("device-connected", connected);
                    if is_trusted {
                        // Off the read loop: the full state is a dozen packets and some reads of this
                        // machine, and the peer's own packets should not wait behind them.
                        let (mgr, id) = (self.clone(), dev_id.to_string());
                        tokio::spawn(async move {
                            mgr.initial_sync(&id).await;
                            // A device that was offline while others were paired learns of them now.
                            mgr.send_pool_sync(&id).await;
                            // The others learn what kind of device it is, if that was news here.
                            if type_learned {
                                mgr.broadcast_pool_sync(Some(&id)).await;
                            }
                        });
                    }
                }
            }
            PACKET_TYPE_HEARTBEAT => {
                let is_reply = pkt.body.get("reply").and_then(|v| v.as_bool()).unwrap_or(false);
                if !is_reply {
                    let _ = tx.send(LinkPacket::new(PACKET_TYPE_HEARTBEAT, serde_json::json!({ "reply": true }))).await;
                }
            }
            PACKET_TYPE_PAIR => {
                // The peer table is only locked to read or change the session itself, never across a
                // send, an emit or the trust store, so one slow connection cannot stall the others.
                let Some(dev_id) = peer_dev_id.clone() else { return };
                // Steps 2 and 3 of pairing v2 (core/pairing.rs) carry no "pair" field.
                if pkt.body.get("pairNonce").is_some() {
                    self.on_pair_nonce(&dev_id, &pkt.body).await;
                    return;
                }
                if pkt.body.get("pairReveal").is_some() {
                    self.on_pair_reveal(&dev_id, &pkt.body).await;
                    return;
                }
                let wants_pair = pkt.body.get("pair").and_then(|v| v.as_bool()).unwrap_or(false);
                let timestamp = pkt.body.get("timestamp").and_then(|v| v.as_i64());
                if wants_pair {
                    if let Some(ts) = timestamp {
                        self.on_pair_request(&dev_id, remote_ip, &pkt.body, ts).await;
                    } else {
                        self.on_pair_accepted(&dev_id, remote_ip).await;
                    }
                } else if pkt.body.get("unpair").and_then(|v| v.as_bool()).unwrap_or(false) {
                    // The peer removed this device (or was removed itself): it lets go of it, and so does this one.
                    {
                        let mut peers = self.net.active_peers.write().await;
                        let Some(peer) = peers.get_mut(&dev_id) else { return };
                        peer.trusted = false;
                        peer.outgoing_pairing = None;
                        peer.incoming_pairing = None;
                    }
                    // Remembered (TrustStore::unpair), so the next pool list does not bring it back.
                    self.stores.trust_store.write().await.unpair(&dev_id);
                    self.forget_permissions(&dev_id);
                    crate::core::events::emit("unpaired", serde_json::json!({
                        "deviceId": dev_id,
                    }));
                } else {
                    // A refusal. It only ends a pairing this side asked for: a device that has not heard of
                    // this one yet (it was offline while it was paired) must never undo a pairing by saying so.
                    let declined = {
                        let mut peers = self.net.active_peers.write().await;
                        let Some(peer) = peers.get_mut(&dev_id) else { return };
                        peer.incoming_pairing = None;
                        peer.outgoing_pairing.take().is_some()
                    };
                    if declined {
                        let err = if pkt.body.get("error").and_then(|v| v.as_str()) == Some(PAIR_ERROR_VERSION) {
                            crate::core::error::LinkError::new(crate::core::error::ErrorCode::Version, PAIR_VERSION_MISMATCH_MESSAGE)
                        } else {
                            crate::core::error::LinkError::refused("The other device declined")
                        };
                        self.pairing_failed(&dev_id, err).await;
                    }
                }
            }
            speedtest::REQUEST => {
                let Some(dev_id) = peer_dev_id.clone() else { return };
                if self.net.active_peers.read().await.get(&dev_id).is_some_and(|p| p.trusted) {
                    let mgr = self.clone();
                    let pkt = pkt.clone();
                    tokio::spawn(async move { mgr.answer_speed_test(&dev_id, pkt).await });
                }
            }
            speedtest::RESPONSE => {
                if let Some(test_id) = pkt.body.get("testId").and_then(|v| v.as_str()) {
                    // Cloned out so the map is not locked while a full channel makes the send wait.
                    let tx = self.net.speedtest_waiters.lock().await.get(test_id).cloned();
                    if let Some(tx) = tx {
                        let _ = tx.send(pkt.clone()).await;
                    }
                }
            }
            share::OFFER | share::ANSWER | share::START | share::DONE => {
                let Some(dev_id) = peer_dev_id.clone() else { return };
                if self.net.active_peers.read().await.get(&dev_id).is_some_and(|p| p.trusted) {
                    let mgr = self.clone();
                    let pkt = pkt.clone();
                    tokio::spawn(async move {
                        match pkt.packet_type.as_str() {
                            share::OFFER => mgr.on_share_offer(&dev_id, pkt).await,
                            share::ANSWER => mgr.on_share_answer(&dev_id, pkt).await,
                            share::START => mgr.on_share_start(&dev_id, pkt).await,
                            _ => mgr.on_share_done(&dev_id, pkt).await,
                        }
                    });
                }
            }
            crate::core::pool::SYNC | crate::core::pool::REMOVE => {
                // Only a paired device may change who is in the pool; the handlers check that.
                let Some(dev_id) = peer_dev_id.clone() else { return };
                let (mgr, pkt) = (self.clone(), pkt.clone());
                tokio::spawn(async move {
                    if pkt.packet_type == crate::core::pool::SYNC {
                        mgr.on_pool_sync(&dev_id, &pkt.body).await;
                    } else {
                        mgr.on_pool_remove(&dev_id, &pkt.body).await;
                    }
                });
            }
            // Plugin traffic is accepted only from paired peers. handle_host_packet acts on what the
            // desktop hosts; anything it does not consume goes to the UI.
            other => {
                let Some(dev_id) = peer_dev_id.as_deref() else { return };
                let trusted = self.net.active_peers.read().await.get(dev_id).is_some_and(|p| p.trusted);
                if !trusted {
                    // The sender believes it is paired but there is no record of it here. That is only worth
                    // telling it when this device REMOVED it (so it is dropped from the pool); a device that
                    // simply has not heard of the sender yet learns of it from the pool and must not be
                    // unpaired by the sender's confusion. Once, and not while a pairing is in flight.
                    // One guard: a second read() while the first is alive waits behind any queued writer,
                    // which itself waits for the first guard, and neither ever finishes.
                    let removed = {
                        let store = self.stores.trust_store.read().await;
                        store.removed_at(dev_id).is_some() && !store.is_paired(dev_id)
                    };
                    let notify = self.net.active_peers.write().await.get_mut(dev_id).filter(|p| removed && !p.notified_not_paired && p.incoming_pairing.is_none() && p.outgoing_pairing.is_none()).map(|peer| {
                        peer.notified_not_paired = true;
                        peer.tx.clone()
                    });
                    if let Some(peer_tx) = notify {
                        let _ = peer_tx.send(LinkPacket::new(PACKET_TYPE_PAIR, serde_json::json!({ "pair": false, "unpair": true }))).await;
                    }
                }
                if trusted && other.starts_with("link.walkietalkie.") {
                    // Walkie-talkie audio runs in the UI over WebRTC; its signalling is the only sign of it here.
                    self.mark_session(dev_id, super::WALKIE_SESSION).await;
                }
                if trusted && SPAWNED_PACKETS.contains(&other) {
                    // Waits here only once MAX_SLOW_IN_FLIGHT of them are already running.
                    let Ok(permit) = link.slow.clone().acquire_owned().await else { return };
                    let (mgr, id, pkt) = (self.clone(), dev_id.to_string(), pkt.clone());
                    tokio::spawn(async move {
                        let _permit = permit;
                        if !mgr.handle_host_packet(&id, &pkt).await {
                            mgr.emit_peer_packet(&id, &pkt).await;
                        }
                    });
                    return;
                }
                if trusted
                    && !self.handle_host_packet(dev_id, pkt).await {
                        self.emit_peer_packet(dev_id, pkt).await;
                    }
            }
        }
    }
}

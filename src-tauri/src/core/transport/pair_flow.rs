// Pairing v2 on a live connection (the protocol itself is core/pairing.rs): the request, the nonce,
// the reveal and the answer, the requester's side and the responder's, plus unpairing.

use std::sync::Arc;
use crate::core::error::{ErrorCode, LinkError};

use sha2::Digest;
use tauri::Emitter;

use tokio::sync::mpsc;

use super::tls::public_key_der;
use super::{DeviceManager, PeerSession, ScanProof, PAIR_TIMEOUT, QR_DIAL_STAGGER, LINK_PORT};
use crate::core::identity::compute_cert_fingerprint;
use crate::core::packet::{LinkPacket, PACKET_TYPE_PAIR};
use crate::core::pairing::{random_nonce, IncomingPair, OutgoingPair, PairError, PAIR_ERROR_VERSION, PAIR_NONCE_TIMEOUT, PAIR_VERSION_MISMATCH_MESSAGE};
use crate::core::pairing_window::Admission;
use crate::core::trust::TrustedDevice;

impl DeviceManager {

    /// Tells whoever waits on this device's pairing that it failed: the request_pairing call still
    /// waiting for the peer's nonce if there is one (it reports the error itself), else the UI.
    pub(super) async fn pairing_failed(&self, device_id: &str, err: LinkError) {
        let waiter = self.pairing.pair_waiters.lock().ok().and_then(|mut w| w.remove(device_id));
        let event = serde_json::json!({ "deviceId": device_id, "reason": err.message.clone(), "code": err.code.as_str() });
        if let Some(waiter) = waiter
            && waiter.send(Err(err)).is_ok() {
                return;
            }
        if let Some(app) = self.app_handle.read().await.as_ref() {
            let _ = app.emit("pairing-failed", event);
        }
    }

    /// Step 1 of pairing v2 arrived (core/pairing.rs): checks it, then answers with this side's nonce. The
    /// prompt waits for the reveal (on_pair_reveal).
    pub(super) async fn on_pair_request(&self, dev_id: &str, remote_ip: &str, body: &serde_json::Value, ts: i64) {
        let refuse = |error: Option<&str>| {
            let mut answer = serde_json::json!({ "pair": false });
            if let Some(error) = error {
                answer["error"] = error.into();
            }
            LinkPacket::new(PACKET_TYPE_PAIR, answer)
        };
        let Some((peer_tx, device_name, peer_cert_der, pending)) = self
            .net.active_peers
            .read()
            .await
            .get(dev_id)
            .map(|p| (p.tx.clone(), p.device_name.clone(), p.cert_der.clone(), p.incoming_pairing.clone()))
        else {
            return;
        };
        let now = std::time::Instant::now();
        // The same request again (sent on a connection that replaced the first one): the same answer, and
        // nothing is spent again (no rate-limit slot, no QR token).
        if let Some(pending) = pending.filter(|p| p.is_same_request(body, ts) && !p.reveal_overdue(now)) {
            if !pending.is_revealed() {
                let _ = peer_tx.send(LinkPacket::new(PACKET_TYPE_PAIR, pending.nonce_body())).await;
            }
            return;
        }
        // Checked before the QR token is looked at, so a refused request cannot use it up.
        if let Some(why) = self.refuse_pair_request(remote_ip, &peer_cert_der, ts) {
            log::warn!("Refused a pair request from {} at {}: {}", dev_id, remote_ip, why);
            let _ = peer_tx.send(refuse(None)).await;
            return;
        }
        // Not v2: an older Link, or a device in the middle that stripped the version to fall back to v1.
        // Refused either way, with a reason the requester can show; the user here is told only while this
        // device takes pair requests at all, so a hidden device shows nothing.
        if !IncomingPair::speaks_v2(body) {
            log::warn!("Refused a pair request from {} at {}: not pairing v2", dev_id, remote_ip);
            let _ = peer_tx.send(refuse(Some(PAIR_ERROR_VERSION))).await;
            let listening = self.discovery.is_visible().await || self.pairing.pairing_window.lock().is_ok_and(|w| w.is_open(now));
            if listening
                && let Some(app) = self.app_handle.read().await.as_ref() {
                    let _ = app.emit("pairing-failed", serde_json::json!({
                        "deviceId": dev_id,
                        "reason": format!("{} runs a different version of Link. Update Link on both devices, then pair again.", device_name),
                        "code": ErrorCode::Version.as_str(),
                    }));
                }
            return;
        }
        // A visible device takes ordinary requests; a hidden one only a QR's one-time token, which works
        // once. Anything else is refused without a prompt.
        let presented = body.get("token").and_then(|v| v.as_str());
        let visible = self.discovery.is_visible().await;
        let (admission, renewed) = self
            .pairing
            .pairing_window
            .lock()
            .map(|mut w| {
                let admission = w.admit(presented, visible, now);
                (admission, w.current_token(now))
            })
            .unwrap_or((Admission::Closed, None));
        // A QR token was just used up: the QR on screen redraws with its replacement, so the next device
        // can scan at once.
        if let (Admission::Qr, Some(token), Some(app)) = (&admission, renewed, self.app_handle.read().await.as_ref()) {
            let _ = app.emit("pairing-token-renewed", serde_json::json!({ "token": token }));
        }
        if matches!(admission, Admission::Closed | Admission::BadToken | Admission::Conflict) {
            log::warn!("Refused a pair request from {}: {:?}", dev_id, admission);
            let _ = peer_tx.send(refuse(None)).await;
            if let (Admission::Conflict, Some(app)) = (&admission, self.app_handle.read().await.as_ref()) {
                let _ = app.emit("pairing-blocked", serde_json::json!({ "deviceName": device_name }));
            }
            return;
        }
        let incoming = match IncomingPair::from_request(body, ts, random_nonce(), admission == Admission::Qr, now) {
            Ok(incoming) => incoming,
            Err(e) => {
                log::warn!("Refused a pair request from {}: {:?}", dev_id, e);
                let _ = peer_tx.send(refuse(None)).await;
                return;
            }
        };
        let answer = LinkPacket::new(PACKET_TYPE_PAIR, incoming.nonce_body());
        match self.net.active_peers.write().await.get_mut(dev_id) {
            Some(peer) => peer.incoming_pairing = Some(incoming),
            None => return,
        }
        let _ = peer_tx.send(answer).await;
    }

    /// Step 3 arrived: the requester revealed its nonce. If it matches its commitment, the user is asked,
    /// with the code.
    pub(super) async fn on_pair_reveal(&self, dev_id: &str, body: &serde_json::Value) {
        let my_key = public_key_der(&self.net.my_cert_der);
        let outcome = {
            let mut peers = self.net.active_peers.write().await;
            let Some(peer) = peers.get_mut(dev_id) else { return };
            let peer_key = public_key_der(&peer.cert_der);
            let Some(incoming) = peer.incoming_pairing.as_mut() else {
                log::warn!("Ignoring a pairing reveal from {} with no request pending", dev_id);
                return;
            };
            match incoming.on_reveal(body, &my_key, &peer_key, std::time::Instant::now()) {
                Ok(code) => Ok((code, incoming.via_qr, peer.device_name.clone(), peer.device_type.clone())),
                // A repeat (resent after a connection swap): the prompt is already up.
                Err(PairError::OutOfOrder) => return,
                Err(e) => {
                    peer.incoming_pairing = None;
                    Err((e, peer.tx.clone()))
                }
            }
        };
        match outcome {
            Ok((code, via_qr, device_name, device_type)) => {
                if let Some(app) = self.app_handle.read().await.as_ref() {
                    let _ = app.emit("incoming-pair-request", serde_json::json!({
                        "deviceId": dev_id,
                        "deviceName": device_name,
                        "deviceType": device_type,
                        "verificationKey": code,
                        // The scanner already verified this device by its QR: nothing to compare.
                        "viaQr": via_qr,
                    }));
                }
            }
            Err((e, peer_tx)) => {
                log::warn!("Refused the pairing reveal from {}: {:?}", dev_id, e);
                let _ = peer_tx.send(LinkPacket::new(PACKET_TYPE_PAIR, serde_json::json!({ "pair": false }))).await;
            }
        }
    }

    /// Step 2 arrived: the responder's nonce. Reveals this side's nonce and hands the code to the waiting
    /// request_pairing call.
    pub(super) async fn on_pair_nonce(&self, dev_id: &str, body: &serde_json::Value) {
        let my_key = public_key_der(&self.net.my_cert_der);
        let outcome = {
            let mut peers = self.net.active_peers.write().await;
            let Some(peer) = peers.get_mut(dev_id) else { return };
            let peer_key = public_key_der(&peer.cert_der);
            let Some(outgoing) = peer.outgoing_pairing.as_mut() else {
                log::warn!("Ignoring a pairing nonce from {} with no request of ours pending", dev_id);
                return;
            };
            match outgoing.on_nonce(body, &my_key, &peer_key, std::time::Instant::now()) {
                Ok(code) => Ok((code, outgoing.reveal_body(), peer.tx.clone())),
                // Only the first nonce counts: the code on screen cannot be changed afterwards.
                Err(PairError::OutOfOrder) => return,
                Err(e) => {
                    peer.outgoing_pairing = None;
                    Err((e, peer.tx.clone()))
                }
            }
        };
        match outcome {
            Ok((code, reveal, peer_tx)) => {
                if let Some(reveal) = reveal {
                    let _ = peer_tx.send(LinkPacket::new(PACKET_TYPE_PAIR, reveal)).await;
                }
                let waiter = self.pairing.pair_waiters.lock().ok().and_then(|mut w| w.remove(dev_id));
                if let Some(waiter) = waiter {
                    let _ = waiter.send(Ok(code));
                }
            }
            Err((e, peer_tx)) => {
                log::warn!("Refused the pairing nonce from {}: {:?}", dev_id, e);
                let _ = peer_tx.send(LinkPacket::new(PACKET_TYPE_PAIR, serde_json::json!({ "pair": false }))).await;
                self.pairing_failed(dev_id, LinkError::unreachable("The other device did not answer in time. Try again.")).await;
            }
        }
    }

    /// The peer accepted this side's request.
    pub(super) async fn on_pair_accepted(self: &Arc<Self>, dev_id: &str, remote_ip: &str) {
        enum Answer {
            Accepted(TrustedDevice),
            // An accept before the nonces were exchanged: an older Link that showed a v1 prompt.
            Premature(mpsc::Sender<LinkPacket>),
            Unsolicited,
        }
        let answer = {
            let mut peers = self.net.active_peers.write().await;
            let Some(peer) = peers.get_mut(dev_id) else { return };
            match peer.outgoing_pairing.as_ref().map(OutgoingPair::is_revealed) {
                None => Answer::Unsolicited,
                Some(false) => {
                    peer.outgoing_pairing = None;
                    Answer::Premature(peer.tx.clone())
                }
                Some(true) => {
                    peer.trusted = true;
                    peer.outgoing_pairing = None;
                    Answer::Accepted(TrustedDevice {
                        device_id: peer.device_id.clone(),
                        device_name: peer.device_name.clone(),
                        cert_pem: peer.cert_pem.clone(),
                        paired_at: chrono::Utc::now().timestamp_millis(),
                        ip_address: Some(remote_ip.to_string()),
                        tailscale_ip: peer.tailscale_ip.clone(),
                        device_type: Some(peer.device_type.clone()),
                    })
                }
            }
        };
        let device = match answer {
            Answer::Accepted(device) => device,
            Answer::Premature(peer_tx) => {
                // Not trusted here; tell it to let go of this device too, since it believes it is paired.
                log::warn!("{} accepted before the pairing nonces were exchanged (an older Link?); refusing", dev_id);
                let _ = peer_tx.send(LinkPacket::new(PACKET_TYPE_PAIR, serde_json::json!({ "pair": false, "unpair": true, "error": PAIR_ERROR_VERSION }))).await;
                self.pairing_failed(dev_id, LinkError::new(ErrorCode::Version, PAIR_VERSION_MISMATCH_MESSAGE)).await;
                return;
            }
            Answer::Unsolicited => {
                // An answer without a request from this side: ignore it, or any device on the network could
                // make itself trusted. LinkPairingHandler.java does the same.
                log::warn!("Ignoring an unsolicited pairing answer from {}", dev_id);
                return;
            }
        };
        self.stores.trust_store.write().await.pair(device);
        if let Some(app) = self.app_handle.read().await.as_ref() {
            let _ = app.emit("pairing-successful", serde_json::json!({ "deviceId": dev_id }));
        }
        let (mgr, id) = (self.clone(), dev_id.to_string());
        tokio::spawn(async move { mgr.pool_joined(&id).await });
    }

    /// Connects to a discovered-but-not-yet-connected device, then sends the pair request.
    /// Returns the verification PIN both screens show.
    pub async fn request_pairing(self: &Arc<Self>, target_device_id: &str) -> Result<String, LinkError> {
        if !self.net.active_peers.read().await.contains_key(target_device_id) {
            let ip = {
                let peers_map = self.discovery.get_discovered_peers();
                let map = peers_map.read().await;
                map.get(target_device_id).map(|p| p.ip.clone())
            }
            .ok_or_else(|| LinkError::not_found(format!("Device {} is not in range", target_device_id)))?;
            self.connect_to(&ip, LINK_PORT).await?;
            self.find_peer(|p| p.device_id == target_device_id)
                .await
                .ok_or_else(|| LinkError::unreachable(format!("Device {} connected but never identified itself", target_device_id)))?;
        }
        self.send_pair_request(target_device_id, None).await
    }

    /// Manual pairing by address: the device ID isn't known until the peer identifies itself. A
    /// scanned QR lists every address the device has ("a,b"); the first that answers is used.
    /// They are tried QR_DIAL_STAGGER apart, in the listed order, rather than each waiting out the
    /// one before, so an address on another network costs a quarter second instead of seconds.
    pub async fn request_pairing_by_ip(self: &Arc<Self>, addresses: &str, scan: Option<ScanProof>) -> Result<(String, String), LinkError> {
        let mut last_error = "No address to connect to".to_string();
        // With a QR the device is known by its key, not only by an address. It may already be connected over
        // another network (several LANs, USB tethering, a network that just changed): then a new connection
        // to it is closed as a duplicate and never shows up at the dialled address, so it is matched by key.
        let wanted = scan.as_ref().map(|s| s.fingerprint.clone());
        let holds_key = move |p: &PeerSession| wanted.as_deref().is_some_and(|f| compute_cert_fingerprint(&p.cert_pem) == f);
        if let Some(id) = self.net.active_peers.read().await.values().find(|p| holds_key(p)).map(|p| p.device_id.clone()) {
            let pin = self.send_pair_request(&id, scan.as_ref().map(|s| s.token.clone())).await?;
            return Ok((pin, id));
        }
        let mut dials = tokio::task::JoinSet::new();
        for (i, ip) in addresses.split(',').map(str::trim).filter(|a| !a.is_empty()).enumerate() {
            let (mgr, ip, holds_key) = (self.clone(), ip.to_string(), holds_key.clone());
            dials.spawn(async move {
                tokio::time::sleep(QR_DIAL_STAGGER * i as u32).await;
                mgr.connect_to(&ip, LINK_PORT).await?;
                mgr.find_peer(|p| p.ip == ip || holds_key(p)).await.ok_or_else(|| LinkError::unreachable(format!("{} connected but never identified itself", ip)))
            });
        }
        let mut found = None;
        while let Some(result) = dials.join_next().await {
            match result {
                Ok(Ok(device_id)) => {
                    found = Some(device_id);
                    break;
                }
                Ok(Err(e)) => last_error = e.message,
                Err(_) => {}
            }
        }
        // The rest are not needed (one that already connected is reconciled by the duplicate rule).
        dials.abort_all();
        let device_id = found.ok_or_else(|| {
            LinkError::unreachable(format!("No answer from {}. Check that both devices are on the same network, then show the QR code again. ({})", addresses, last_error))
        })?;
        // A scanned QR names the device's key. Whoever answered must hold it, or something sits between
        // this phone and the device.
        if let Some(scan) = &scan {
            let actual = self.net.active_peers.read().await.get(&device_id).map(|p| compute_cert_fingerprint(&p.cert_pem));
            if actual.as_deref() != Some(scan.fingerprint.as_str()) {
                return Err(LinkError::refused("That is not the device in the QR code. Pairing stopped."));
            }
        }
        let pin = self.send_pair_request(&device_id, scan.as_ref().map(|s| s.token.clone())).await?;
        Ok((pin, device_id))
    }

    /// Sends a v2 pair request (core/pairing.rs) and waits for the peer's nonce, which the code needs.
    /// Returns the code once it can be shown; an older Link never sends a nonce, which ends in a clear error
    /// after PAIR_NONCE_TIMEOUT instead of a code nobody can match.
    async fn send_pair_request(&self, target_device_id: &str, token: Option<String>) -> Result<String, LinkError> {
        let now_secs = chrono::Utc::now().timestamp();
        let outgoing = OutgoingPair::new(now_secs, random_nonce(), token, std::time::Instant::now());
        let request = LinkPacket::new(PACKET_TYPE_PAIR, outgoing.request_body());
        let (code_tx, code_rx) = tokio::sync::oneshot::channel();
        let peer_tx = {
            let mut peers = self.net.active_peers.write().await;
            let peer = peers
                .get_mut(target_device_id)
                .ok_or_else(|| LinkError::not_found(format!("Device {} not found or offline", target_device_id)))?;
            peer.outgoing_pairing = Some(outgoing);
            peer.tx.clone()
        };
        if let Ok(mut waiters) = self.pairing.pair_waiters.lock() {
            waiters.insert(target_device_id.to_string(), code_tx);
        }
        let _ = peer_tx.send(request).await;

        let is_this_request = |p: &PeerSession| p.outgoing_pairing.as_ref().is_some_and(|o| o.timestamp == now_secs);
        let code = match tokio::time::timeout(PAIR_NONCE_TIMEOUT, code_rx).await {
            Ok(Ok(result)) => result,
            _ => {
                if let Ok(mut waiters) = self.pairing.pair_waiters.lock() {
                    waiters.remove(target_device_id);
                }
                Err(LinkError::new(ErrorCode::Version, "The other device did not continue pairing. Make sure Link is up to date on both devices, then try again."))
            }
        };
        if code.is_err() {
            if let Some(p) = self.net.active_peers.write().await.get_mut(target_device_id).filter(|p| is_this_request(p) && !p.outgoing_pairing.as_ref().is_some_and(OutgoingPair::is_revealed)) {
                p.outgoing_pairing = None;
            }
            return code;
        }

        let (peers, app, device_id) = (self.net.active_peers.clone(), self.app_handle.clone(), target_device_id.to_string());
        tokio::spawn(async move {
            tokio::time::sleep(PAIR_TIMEOUT).await;
            let timed_out = peers.write().await.get_mut(&device_id).is_some_and(|p| {
                let pending = p.outgoing_pairing.as_ref().is_some_and(|o| o.timestamp == now_secs);
                if pending {
                    p.outgoing_pairing = None;
                }
                pending
            });
            if let (true, Some(app)) = (timed_out, app.read().await.as_ref()) {
                let _ = app.emit("pairing-failed", serde_json::json!({ "deviceId": device_id, "reason": "The other device did not answer", "code": ErrorCode::Unreachable.as_str() }));
            }
        });
        code
    }

    pub async fn accept_pairing(self: &Arc<Self>, target_device_id: &str) -> Result<(), LinkError> {
        // The session is changed under the lock; the send, the trust store and the event come after it.
        // Only a request whose reveal checked out (so the user saw the real code) can be accepted.
        let accepted = self.net.active_peers.write().await.get_mut(target_device_id).filter(|peer| peer.incoming_pairing.as_ref().is_some_and(IncomingPair::is_revealed)).map(|peer| {
            peer.trusted = true;
            peer.incoming_pairing = None;
            let device = TrustedDevice {
                device_id: peer.device_id.clone(),
                device_name: peer.device_name.clone(),
                cert_pem: peer.cert_pem.clone(),
                paired_at: chrono::Utc::now().timestamp_millis(),
                ip_address: Some(peer.ip.clone()),
                tailscale_ip: peer.tailscale_ip.clone(),
                device_type: Some(peer.device_type.clone()),
            };
            (peer.tx.clone(), device)
        });
        let Some((peer_tx, device)) = accepted else {
            return Err(format!("Peer session {} not active", target_device_id).into());
        };
        let pair_pkt = LinkPacket::new(PACKET_TYPE_PAIR, serde_json::json!({
            "pair": true,
        }));
        let _ = peer_tx.send(pair_pkt).await;

        let paired_id = device.device_id.clone();
        self.stores.trust_store.write().await.pair(device);

        if let Some(app) = self.app_handle.read().await.as_ref() {
            let _ = app.emit("pairing-successful", serde_json::json!({
                "deviceId": paired_id,
            }));
        }

        let mgr = self.clone();
        tokio::spawn(async move { mgr.pool_joined(&paired_id).await });
        Ok(())
    }

    pub async fn reject_pairing(&self, target_device_id: &str) -> Result<(), LinkError> {
        let rejected = self.net.active_peers.write().await.get_mut(target_device_id).map(|peer| {
            peer.trusted = false;
            peer.outgoing_pairing = None;
            peer.incoming_pairing = None;
            peer.tx.clone()
        });
        if let Some(peer_tx) = rejected {
            let pair_pkt = LinkPacket::new(PACKET_TYPE_PAIR, serde_json::json!({
                "pair": false,
            }));
            let _ = peer_tx.send(pair_pkt).await;

            if let Some(app) = self.app_handle.read().await.as_ref() {
                let _ = app.emit("pairing-failed", serde_json::json!({
                    "deviceId": target_device_id,
                    "reason": "Cancelled by user",
                    "code": ErrorCode::Cancelled.as_str(),
                }));
            }
        }
        Ok(())
    }

    pub async fn unpair(&self, target_device_id: &str) -> Result<(), LinkError> {
        self.release(target_device_id, true).await
    }

    /// Lets go of a paired device. `remember` records when (TrustStore::unpair), so a pool list cannot
    /// bring it straight back; leaving the pool does not, so joining it again brings everyone back.
    pub(crate) async fn release(&self, target_device_id: &str, remember: bool) -> Result<(), LinkError> {
        {
            let mut store = self.stores.trust_store.write().await;
            if remember {
                store.unpair(target_device_id);
            } else {
                store.forget(target_device_id);
            }
        }
        self.forget_permissions(target_device_id);

        let unpaired = self.net.active_peers.write().await.get_mut(target_device_id).map(|peer| {
            peer.trusted = false;
            peer.tx.clone()
        });
        if let Some(peer_tx) = unpaired {
            let pair_pkt = LinkPacket::new(PACKET_TYPE_PAIR, serde_json::json!({
                "pair": false,
                "unpair": true,
            }));
            let _ = peer_tx.send(pair_pkt).await;
        }

        if let Some(app) = self.app_handle.read().await.as_ref() {
            let _ = app.emit("unpaired", serde_json::json!({
                "deviceId": target_device_id,
            }));
        }

        Ok(())
    }
}

/// Why an incoming pair request is refused before any prompt, if it is: too many from this address, a
/// timestamp (the salt of the code) that is not current, or one another certificate already offered.
/// The timestamp stays in seconds, as both apps send it today.
impl DeviceManager {
    fn refuse_pair_request(&self, remote_ip: &str, peer_cert_der: &[u8], timestamp: i64) -> Option<&'static str> {
        if !self.pairing.request_limiter.allow(remote_ip, std::time::Instant::now()) {
            return Some("too many pair requests from this address");
        }
        let now = chrono::Utc::now().timestamp();
        if !crate::core::pairing::timestamp_is_fresh(timestamp, now) {
            return Some("its timestamp is more than two minutes from this device's clock");
        }
        let fingerprint = hex::encode(sha2::Sha256::digest(peer_cert_der));
        let mut seen = self.pairing.replay_guard.lock().unwrap_or_else(|e| e.into_inner());
        if !seen.admit(&fingerprint, timestamp, now) {
            return Some("its timestamp was already used by another device");
        }
        None
    }
}


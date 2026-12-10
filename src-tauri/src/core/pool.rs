// The Trusted Pool: pair once with any device in your set and every device in it trusts the newcomer, with
// no second pairing. The human gate is the one approval at the first pairing.
//
// Membership is a last-writer-wins set that every member converges on, whatever order devices come and go:
//   * a pairing carries the time it happened (`pairedAt`); a removal carries the time it was made
//     (`removedAt`) and is remembered, not just applied;
//   * a device is in the pool when its pairing is newer than its removal (pairing it again on purpose
//     is always newer, see TrustStore::pair);
//   * a pool list carries both the pairings and the removals, so a device that was offline learns of
//     new members AND of dropped ones when it reconnects, and cannot bring a dropped one back: whoever
//     sees a removal it did not know passes it on, and a member that lists a device removed here is told.
//
// Lists are accepted ONLY from a device this one has already paired with. Anyone can open a connection, so a
// list from a stranger would let it vouch for itself. Android implements the same protocol
// (LinkDeviceManager.java); keep the two in step.

use crate::error::LinkError;
use std::collections::HashMap;

use serde_json::{Value, json};

use crate::core::identity::{compute_cert_fingerprint, received_device_name};
use crate::core::packet::LinkPacket;
use crate::core::transport::DeviceManager;
use crate::core::trust::{TrustStore, TrustedDevice};

pub const SYNC: &str = "link.pool.sync";
pub const REMOVE: &str = "link.pool.remove";

/// This device, as it appears in its own list.
pub struct Me<'a> {
    pub device_id: &'a str,
    pub device_name: &'a str,
    pub cert_pem: &'a str,
    /// "desktop" here; listed so the others can show the right icon before this device connects to them.
    pub device_type: &'a str,
}

/// Every paired device with its certificate and last known address, and this device itself. `live`
/// holds the address of each current connection, used when no address is stored.
pub fn sync_list(store: &TrustStore, me: &Me, live: &HashMap<String, String>) -> Vec<Value> {
    let mut list: Vec<Value> = store
        .list()
        .into_iter()
        .map(|d| {
            let ip = d.ip_address.clone().filter(|ip| !ip.is_empty()).or_else(|| live.get(&d.device_id).cloned()).unwrap_or_default();
            let mut entry = json!({
                "deviceId": d.device_id,
                "deviceName": d.device_name,
                "certPem": d.cert_pem,
                "lastKnownIp": ip,
                "pairedAt": d.paired_at,
            });
            // Its type, when known, so a member that has never been connected to it still shows the right icon.
            if let Some(device_type) = &d.device_type {
                entry["deviceType"] = device_type.clone().into();
            }
            entry
        })
        .collect();
    // This device's own entry has no pairing time: whoever receives the list already pairs with it.
    list.push(json!({
        "deviceId": me.device_id,
        "deviceName": me.device_name,
        "certPem": me.cert_pem,
        "lastKnownIp": "",
        "deviceType": me.device_type,
    }));
    list
}

/// Every removal this device knows of, for a pool list.
pub fn removal_list(store: &TrustStore) -> Vec<Value> {
    store.removals().into_iter().map(|(id, at)| json!({ "deviceId": id, "removedAt": at })).collect()
}

/// The latest time accepted from a peer for a pairing or a removal. A time far in the future would
/// outrank every later change, so one bad clock or bad peer could keep a device in or out for good;
/// anything past a day of clock skew is taken as now + a day.
pub fn latest_peer_time() -> i64 {
    chrono::Utc::now().timestamp_millis().saturating_add(24 * 60 * 60 * 1000)
}

/// Whether a connection that presented `cert_der` is the device pinned with `pinned_pem`. No pin, or a
/// pin that does not parse or holds no certificate, matches nothing.
pub fn presents_pinned_cert(pinned_pem: Option<&str>, cert_der: &[u8]) -> bool {
    if cert_der.is_empty() {
        return false;
    }
    let Some(pinned) = pinned_pem.map(compute_cert_fingerprint).filter(|f| !f.is_empty()) else { return false };
    pinned == hex::encode(<sha2::Sha256 as sha2::Digest>::digest(cert_der))
}

/// What a received list changed.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Learned {
    /// Devices added to the pool.
    pub added: Vec<String>,
    /// Devices dropped because the list told of their removal.
    pub removed: Vec<String>,
    /// Devices the sender lists although they were removed here after it paired them: (id, removal time).
    pub stale: Vec<(String, i64)>,
    /// Known devices whose type this list filled in (so the device list can show the right icon).
    pub typed: Vec<String>,
}

/// The entries of a received list whose `deviceId` is well formed; the rest never reach the trust store.
pub fn well_formed(list: Vec<Value>) -> Vec<Value> {
    list.into_iter()
        .filter(|e| e.get("deviceId").and_then(|v| v.as_str()).is_some_and(crate::core::identity::is_valid_device_id))
        .collect()
}

/// Merges a received list into this device's pool. A known device keeps the certificate it was paired with
/// (a list can never replace it); only its address may be refreshed, quietly.
pub fn learn(
    store: &mut TrustStore,
    entries: &[Value],
    removals: &[Value],
    my_id: &str,
    sender_id: &str,
    sender_ip: &str,
    blocked: &dyn Fn(&str) -> bool,
) -> Learned {
    let mut learned = Learned::default();
    let latest = latest_peer_time();

    for removal in removals {
        let id = removal.get("deviceId").and_then(|v| v.as_str()).unwrap_or("");
        let at = removal.get("removedAt").and_then(|v| v.as_i64()).unwrap_or(0).min(latest);
        // Nobody removes this device or the one vouching from this device's own pool.
        if id.is_empty() || id == my_id || id == sender_id {
            continue;
        }
        let was_paired = store.is_paired(id);
        if store.remove_device(id, at) && was_paired && !store.is_paired(id) {
            learned.removed.push(id.to_string());
        }
    }

    for entry in entries {
        let id = entry.get("deviceId").and_then(|v| v.as_str()).unwrap_or("");
        if id.is_empty() || id == my_id || blocked(id) {
            continue;
        }
        // The sender's own entry has no address of its own: it is the one this list arrived from.
        let ip = entry
            .get("lastKnownIp")
            .and_then(|v| v.as_str())
            .filter(|ip| !ip.is_empty())
            .or_else(|| (id == sender_id && !sender_ip.is_empty()).then_some(sender_ip));
        // A type the entry gives, if it is a plain word. It fills in a type this device does not know yet; one it
        // learned from the device itself is kept.
        let listed_type = entry.get("deviceType").and_then(|v| v.as_str()).filter(|t| TrustStore::valid_device_type(t));
        if store.is_paired(id) {
            if let Some(ip) = ip {
                store.set_ip(id, ip);
            }
            if let Some(device_type) = listed_type
                && store.get(id).is_some_and(|d| d.device_type.is_none())
                && store.set_device_type(id, device_type) {
                    learned.typed.push(id.to_string());
                }
            continue;
        }
        let paired_at = entry.get("pairedAt").and_then(|v| v.as_i64()).unwrap_or(0).min(latest);
        // Let go of here on this device's own account: only a newer pairing brings it back, and the
        // sender is not told to drop it (it may well still belong in the pool).
        if store.locally_removed_at(id).is_some_and(|at| paired_at <= at) {
            continue;
        }
        if let Some(removed_at) = store.removed_at(id)
            && paired_at <= removed_at {
                if id != sender_id {
                    learned.stale.push((id.to_string(), removed_at));
                }
                continue;
            }
        let cert_pem = entry.get("certPem").and_then(|v| v.as_str()).unwrap_or("");
        if compute_cert_fingerprint(cert_pem).is_empty() {
            continue;
        }
        let name = entry.get("deviceName").and_then(|v| v.as_str()).and_then(received_device_name).unwrap_or_else(|| "Unknown device".into());
        store.pair(TrustedDevice {
            device_id: id.to_string(),
            device_name: name,
            cert_pem: cert_pem.to_string(),
            paired_at: if paired_at > 0 { paired_at } else { chrono::Utc::now().timestamp_millis() },
            ip_address: ip.map(str::to_string),
            tailscale_ip: None,
            device_type: listed_type.map(str::to_string),
        });
        learned.added.push(id.to_string());
    }
    learned
}

impl DeviceManager {
    async fn pool_sync_packet(&self) -> LinkPacket {
        let live: HashMap<String, String> = self.net.active_peers.read().await.iter()// A tunnel's loopback address means nothing to another device.
            .filter(|(_, p)| !crate::core::internet::is_tunnel_addr(&p.ip))
            .map(|(id, p)| (id.clone(), p.ip.clone())).collect();
        let name = self.stores.device_name.read().await.clone();
        let store = self.stores.trust_store.read().await;
        let me = Me {
            device_id: &self.identity.device_id,
            device_name: &name,
            cert_pem: &self.identity.cert_pem,
            device_type: &self.identity.device_type,
        };
        LinkPacket::new(SYNC, json!({ "trustList": sync_list(&store, &me, &live), "removed": removal_list(&store) }))
    }

    async fn trusted_senders(&self, except: &[&str]) -> Vec<tokio::sync::mpsc::Sender<LinkPacket>> {
        self.net.active_peers.read().await.values().filter(|p| p.trusted && !except.contains(&p.device_id.as_str())).map(|p| p.tx.clone()).collect()
    }

    /// Tells one paired, connected device who is in the pool.
    pub(crate) async fn send_pool_sync(&self, device_id: &str) {
        let tx = self.net.active_peers.read().await.get(device_id).filter(|p| p.trusted).map(|p| p.tx.clone());
        if let Some(tx) = tx {
            let _ = tx.send(self.pool_sync_packet().await).await;
        }
    }

    /// Tells every paired, connected device (but `except`) who is in the pool.
    pub(crate) async fn broadcast_pool_sync(&self, except: Option<&str>) {
        let packet = self.pool_sync_packet().await;
        for tx in self.trusted_senders(&except.into_iter().collect::<Vec<_>>()).await {
            let _ = tx.send(packet.clone()).await;
        }
    }

    /// A device was just paired: set it up and tell the rest of the pool.
    pub(crate) async fn pool_joined(&self, device_id: &str) {
        self.close_unpinned_session(device_id).await;
        self.on_paired(device_id, crate::core::permissions::PairRoute::Here).await;
        self.broadcast_pool_sync(None).await;
    }

    /// Closes the open connection that claims `device_id` when the certificate it presented is not the one
    /// now pinned for that id. Anyone can claim an id while it is unknown here (the connection is just not
    /// trusted), so once the id is paired, such a connection is someone else's. Returns whether a
    /// connection that holds the pinned certificate is open.
    pub(crate) async fn close_unpinned_session(&self, device_id: &str) -> bool {
        let pinned = self.stores.trust_store.read().await.get(device_id).map(|d| d.cert_pem.clone());
        let mut peers = self.net.active_peers.write().await;
        let Some(peer) = peers.get(device_id) else { return false };
        if presents_pinned_cert(pinned.as_deref(), &peer.cert_der) {
            return true;
        }
        log::warn!("Closing the connection claiming to be {} at {}: its certificate is not the one paired", device_id, peer.ip);
        peer.shutdown.notify_one();
        peers.remove(device_id);
        false
    }

    /// A device just entered the pool through a list: a connection already open to it was made before it
    /// was trusted, so it is trusted from now on instead of staying ignored until it reconnects, but only
    /// when it presented the certificate the list vouched for.
    async fn admit_pool_member(&self, device_id: &str) {
        let pinned = self.close_unpinned_session(device_id).await;
        let connected = if pinned {
            self.net.active_peers.write().await.get_mut(device_id).map(|p| {
                p.trusted = true;
                p.to_json()
            })
        } else {
            None
        };
        if let Some(session) = connected.clone() {
            crate::core::events::emit("device-connected", session);
        }
        self.on_paired(device_id, crate::core::permissions::PairRoute::Pool).await;
        if connected.is_some() {
            self.send_pool_sync(device_id).await;
        }
    }

    /// A pool list arrived. Only a paired device may vouch for others.
    pub(crate) async fn on_pool_sync(&self, sender: &str, body: &Value) {
        let sender_ip = {
            let peers = self.net.active_peers.read().await;
            match peers.get(sender) {
                Some(peer) if peer.trusted => if crate::core::internet::is_tunnel_addr(&peer.ip) { String::new() } else { peer.ip.clone() },
                _ => {
                    log::warn!("Ignored a pool list from {}: not a paired device", sender);
                    return;
                }
            }
        };
        let entries = well_formed(body.get("trustList").and_then(|v| v.as_array()).cloned().unwrap_or_default());
        let removals = well_formed(body.get("removed").and_then(|v| v.as_array()).cloned().unwrap_or_default());
        let learned = {
            let mut store = self.stores.trust_store.write().await;
            if !store.is_paired(sender) {
                return;
            }
            learn(&mut store, &entries, &removals, &self.identity.device_id, sender, &sender_ip, &|id| self.is_blocked(id))
        };

        // The sender missed a removal made here: say so, and it drops the device when it has caught up.
        if !learned.stale.is_empty() {
            let tx = self.net.active_peers.read().await.get(sender).map(|p| p.tx.clone());
            if let Some(tx) = tx {
                for (id, at) in &learned.stale {
                    let _ = tx.send(LinkPacket::new(REMOVE, json!({ "deviceId": id, "removedAt": at }))).await;
                }
            }
        }
        for id in &learned.removed {
            log::info!("Dropped {} from the pool: removed, as {} told", id, sender);
            let _ = self.unpair(id).await;
        }
        for id in &learned.added {
            log::info!("Learned {} from the pool via {}", id, sender);
            self.admit_pool_member(id).await;
        }
        let members_changed = !learned.added.is_empty() || !learned.removed.is_empty();
        if !members_changed && learned.typed.is_empty() {
            return;
        }
        crate::core::events::emit("trust-list-updated", json!({}));
        // Only a type was filled in: the window is told, the pool need not be.
        if !members_changed {
            return;
        }
        // The rest of the pool may not know either.
        self.broadcast_pool_sync(Some(sender)).await;
    }

    /// A paired device asks for another to be removed from the pool.
    pub(crate) async fn on_pool_remove(&self, sender: &str, body: &Value) {
        if !self.net.active_peers.read().await.get(sender).is_some_and(|p| p.trusted) {
            return;
        }
        let Some(target) = body.get("deviceId").and_then(|v| v.as_str()).filter(|t| crate::core::identity::is_valid_device_id(t)) else { return };
        if target == self.identity.device_id || target == sender {
            return;
        }
        let at = body.get("removedAt").and_then(|v| v.as_i64()).unwrap_or_else(|| chrono::Utc::now().timestamp_millis()).min(latest_peer_time());
        // Only a removal this device did not know about is applied and passed on, so it cannot loop.
        let changed = self.stores.trust_store.write().await.remove_device(target, at);
        if !changed {
            return;
        }
        log::info!("{} asked to remove {} from the pool", sender, target);
        let packet = LinkPacket::new(REMOVE, json!({ "deviceId": target, "removedAt": at }));
        for tx in self.trusted_senders(&[sender, target]).await {
            let _ = tx.send(packet.clone()).await;
        }
        let _ = self.unpair(target).await;
    }

    /// The user removed a device: every member is told (and the ones offline learn it from the lists they
    /// get when they return), then this device lets go of it.
    pub async fn unpair_from_pool(&self, target: &str) -> Result<(), LinkError> {
        let at = chrono::Utc::now().timestamp_millis();
        self.stores.trust_store.write().await.remove_device(target, at);
        let packet = LinkPacket::new(REMOVE, json!({ "deviceId": target, "removedAt": at }));
        for tx in self.trusted_senders(&[target]).await {
            let _ = tx.send(packet.clone()).await;
        }
        self.unpair(target).await
    }

    /// Leaves the pool: every paired device is let go of.
    pub async fn exit_pool(&self) {
        let ids: Vec<String> = self.stores.trust_store.read().await.list().into_iter().map(|d| d.device_id).collect();
        for id in ids {
            let _ = self.release(&id, false).await;
        }
    }
}

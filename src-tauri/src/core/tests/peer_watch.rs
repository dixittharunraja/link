// The phone hears devices come and go (core/peer_watch.rs, ffi.rs set_peer_watch).

use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::json;

use super::helpers::TempDir;
use crate::core::packet::LinkPacket;
use crate::core::platform::PeerWatch;
use crate::core::transport::DeviceManager;

const PHONE: &str = "phone-peerwatch-0123456789abcdef";

#[derive(Default)]
struct RecordingHost {
    peers: Mutex<Vec<(String, bool)>>,
    /// Holds the first call this long, as a host busy on its own thread would.
    slow_first: Option<Duration>,
}

impl PeerWatch for RecordingHost {
    fn on_peer(&self, device_id: String, connected: bool) {
        let first = self.peers.lock().unwrap().is_empty();
        if let Some(wait) = self.slow_first.filter(|_| first) {
            std::thread::sleep(wait);
        }
        self.peers.lock().unwrap().push((device_id, connected));
    }
}

impl RecordingHost {
    async fn heard(&self, id: &str, n: usize) -> Vec<(String, bool)> {
        for _ in 0..200 {
            if self.peers.lock().unwrap().iter().filter(|(d, _)| d == id).count() >= n {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        self.peers.lock().unwrap().iter().filter(|(d, _)| d == id).cloned().collect()
    }
}

async fn manager(label: &str) -> (Arc<DeviceManager>, tokio::sync::mpsc::Receiver<LinkPacket>, TempDir) {
    let dir = TempDir::new(label);
    let mgr = super::helpers::manager_in(dir.path());
    let (rx, _token) = mgr.insert_test_peer(PHONE, "10.0.0.9").await;
    (mgr, rx, dir)
}

#[tokio::test]
async fn the_host_hears_peers_connect_and_disconnect() {
    let (mgr, _rx, _dir) = manager("pw-peers").await;
    let host = Arc::new(RecordingHost::default());
    mgr.set_peer_watch(host.clone());
    tokio::time::sleep(Duration::from_millis(20)).await;
    let id = "peer-peerwatch-events-0123456789ab";
    crate::core::events::emit("device-connected", json!({ "deviceId": id }));
    crate::core::events::emit("device-disconnected", json!({ "deviceId": id }));
    assert_eq!(host.heard(id, 2).await, vec![(id.to_string(), true), (id.to_string(), false)]);
}

#[tokio::test]
async fn a_device_paired_while_connected_reaches_the_host_as_connected() {
    let (mgr, _rx, _dir) = manager("pw-paired").await;
    let host = Arc::new(RecordingHost::default());
    mgr.set_peer_watch(host.clone());
    tokio::time::sleep(Duration::from_millis(20)).await;
    let id = "peer-peerwatch-paired-0123456789ab";
    crate::core::events::emit("pairing-successful", json!({ "deviceId": id }));
    assert_eq!(host.heard(id, 1).await, vec![(id.to_string(), true)]);
}

#[tokio::test]
async fn a_host_that_missed_events_hears_who_is_connected() {
    let (mgr, _rx, _dir) = manager("pw-lagged").await;
    let host = Arc::new(RecordingHost { slow_first: Some(Duration::from_millis(300)), ..Default::default() });
    mgr.set_peer_watch(host.clone());
    tokio::time::sleep(Duration::from_millis(20)).await;
    // The first call holds the watch while far more events than the bus keeps go by.
    crate::core::events::emit("device-connected", json!({ "deviceId": "peer-peerwatch-first-0123456789ab" }));
    tokio::time::sleep(Duration::from_millis(30)).await;
    for n in 0..400 {
        crate::core::events::emit("noise", json!({ "n": n }));
    }
    assert_eq!(host.heard(PHONE, 1).await, vec![(PHONE.to_string(), true)], "the connected phone is told again");
}

#[tokio::test]
async fn a_new_watch_replaces_the_old_one() {
    let (mgr, _rx, _dir) = manager("pw-replace").await;
    let old = Arc::new(RecordingHost::default());
    let new = Arc::new(RecordingHost::default());
    mgr.set_peer_watch(old.clone());
    mgr.set_peer_watch(new.clone());
    tokio::time::sleep(Duration::from_millis(20)).await;
    let id = "peer-peerwatch-replace-0123456789ab";
    crate::core::events::emit("device-connected", json!({ "deviceId": id }));
    assert_eq!(new.heard(id, 1).await.len(), 1);
    assert!(old.peers.lock().unwrap().iter().all(|(d, _)| d != id), "the old host hears nothing more");
}

#[tokio::test]
async fn send_through_the_core_reaches_a_connected_peer() {
    let (mgr, mut rx, _dir) = manager("pw-send").await;
    assert!(mgr.send_packet(PHONE, "link.battery", json!({ "level": 1 })).await.is_ok());
    let sent = tokio::time::timeout(Duration::from_millis(500), rx.recv()).await.unwrap().unwrap();
    assert_eq!(sent.packet_type, "link.battery");
}

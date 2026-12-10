use crate::core::discovery::privacy_token;

// A hidden device announces only this token, and the other side recognises it by computing the same
// value. The expected string comes from an independent SHA-256 (Node's crypto): lowercase hex, first 32 digits.
#[test]
fn privacy_token_matches_the_independent_vector() {
    assert_eq!(privacy_token("device-123", "ab12cd"), "9658d2b2c41171343ad5e2fa60f48806");
}

#[test]
fn privacy_token_depends_on_both_id_and_fingerprint() {
    let base = privacy_token("device-123", "ab12cd");
    assert_ne!(base, privacy_token("device-124", "ab12cd"));
    assert_ne!(base, privacy_token("device-123", "ab12ce"));
    assert_eq!(base.len(), 32);
}

#[test]
fn an_announcement_with_a_malformed_id_is_ignored() {
    use crate::core::discovery::parse_announcement;
    use crate::core::packet::LinkPacket;
    let paired = std::collections::HashMap::new();
    let announce = |id: &str| LinkPacket::new("link.identity", serde_json::json!({ "deviceId": id, "deviceName": "TV", "deviceType": "tv" }));
    assert!(parse_announcement(&announce("a"), &paired).is_none(), "too short");
    assert!(parse_announcement(&announce(&"!".repeat(40)), &paired).is_none(), "not an id at all");
    let good = "0123456789abcdef0123456789abcdef";
    assert_eq!(parse_announcement(&announce(good), &paired).map(|(id, _, _)| id).as_deref(), Some(good));
}

// ---- the multicast lock the phone holds while discovery needs to hear broadcasts ----

use crate::core::discovery::DiscoveryManager;
use crate::core::platform::Network;
use std::sync::Arc;

#[derive(Default)]
struct RecordingLock(std::sync::Mutex<Vec<bool>>);

impl Network for RecordingLock {
    fn set_multicast(&self, wanted: bool) {
        self.0.lock().unwrap().push(wanted);
    }
}

impl RecordingLock {
    fn calls(&self) -> Vec<bool> {
        self.0.lock().unwrap().clone()
    }
}

fn discovery_with_lock(label: &str) -> (Arc<DiscoveryManager>, Arc<RecordingLock>, super::helpers::TempDir) {
    let dir = super::helpers::TempDir::new(label);
    let identity = crate::core::identity::load_or_create_identity(dir.path(), &crate::core::platform::NoKeyProtection, &super::helpers::desktop_profile()).unwrap();
    let discovery = Arc::new(DiscoveryManager::new(identity));
    let lock = Arc::new(RecordingLock::default());
    discovery.set_network(lock.clone());
    (discovery, lock, dir)
}

#[test]
fn the_multicast_lock_follows_fast_mode() {
    let (discovery, lock, _dir) = discovery_with_lock("mc-fast");
    discovery.set_fast_mode(false);
    assert_eq!(lock.calls(), Vec::<bool>::new(), "not held, not wanted: nothing to tell");
    discovery.set_fast_mode(true);
    discovery.set_fast_mode(true);
    assert_eq!(lock.calls(), vec![true], "told once when it flips, never every tick");
    discovery.set_fast_mode(false);
    assert_eq!(lock.calls(), vec![true, false]);
}

#[tokio::test]
async fn the_app_in_use_window_holds_the_lock_then_lets_go() {
    let (discovery, lock, _dir) = discovery_with_lock("mc-window");
    discovery.set_fast_mode(false);
    discovery.listen_for(std::time::Duration::from_millis(50));
    assert_eq!(lock.calls(), vec![true]);
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    assert_eq!(lock.calls(), vec![true, false], "let go once the window passes");
}

#[tokio::test]
async fn fast_mode_ending_inside_the_window_keeps_the_lock() {
    let (discovery, lock, _dir) = discovery_with_lock("mc-overlap");
    discovery.set_fast_mode(true);
    discovery.listen_for(std::time::Duration::from_millis(50));
    discovery.set_fast_mode(false);
    assert_eq!(lock.calls(), vec![true], "still inside the window");
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    assert_eq!(lock.calls(), vec![true, false]);
}

#[test]
fn the_host_ends_up_told_what_discovery_wants_under_contention() {
    // The reconnect loop, the end-of-window timer and the app coming to the front change it from different
    // threads; the host's lock must end in the state discovery last decided, never stuck the other way.
    #[derive(Default)]
    struct SlowLock(std::sync::Mutex<Option<bool>>);
    impl Network for SlowLock {
        fn set_multicast(&self, wanted: bool) {
            // Acquiring is slower than letting go, so an unguarded "hold" can land after a later "let go".
            if wanted {
                std::thread::sleep(std::time::Duration::from_micros(200));
            }
            *self.0.lock().unwrap() = Some(wanted);
        }
    }
    let dir = super::helpers::TempDir::new("mc-race");
    let identity = crate::core::identity::load_or_create_identity(dir.path(), &crate::core::platform::NoKeyProtection, &super::helpers::desktop_profile()).unwrap();
    for _ in 0..50 {
        let discovery = Arc::new(DiscoveryManager::new(identity.clone()));
        let lock = Arc::new(SlowLock::default());
        discovery.set_network(lock.clone());
        let threads: Vec<_> = (0..4)
            .map(|t| {
                let d = discovery.clone();
                std::thread::spawn(move || {
                    for i in 0..200 {
                        d.set_fast_mode((i + t) % 2 == 0);
                    }
                })
            })
            .collect();
        threads.into_iter().for_each(|t| t.join().unwrap());
        discovery.set_fast_mode(false);
        let told = *lock.0.lock().unwrap();
        assert!(told != Some(true), "discovery wants no lock, but the host was last told to hold it");
    }
}

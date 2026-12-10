// Device features through the platform's `Device` adapter (core/platform): the core decides who hears about a
// change and builds the packets; the adapter only reads and acts on the OS.

use std::sync::Arc;
use std::time::Duration;


use super::helpers::{allow, connect, sent, RecordingDevice, TempDir};
use crate::core::packet::LinkPacket;
use crate::core::platform::{Battery, CallEvent, DndState, Platform, Session, Sink};
use crate::core::transport::DeviceManager;

const A: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const B: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

async fn core(device: RecordingDevice) -> (Arc<DeviceManager>, Arc<RecordingDevice>, TempDir) {
    let dir = TempDir::new("device");
    let mgr = super::helpers::manager_in(dir.path());
    let device = Arc::new(device);
    mgr.set_platform(Platform { device: device.clone(), ..Platform::default() });
    mgr.start_device_news();
    (mgr, device, dir)
}

fn of_type<'a>(packets: &'a [LinkPacket], kind: &str) -> Vec<&'a LinkPacket> {
    packets.iter().filter(|p| p.packet_type == kind).collect()
}

#[tokio::test]
async fn watchers_run_only_while_a_paired_device_is_connected() {
    let (mgr, device, _dir) = core(RecordingDevice::default()).await;
    let _a = connect(&mgr, A, "127.0.0.2").await;
    let _b = connect(&mgr, B, "127.0.0.3").await;
    assert_eq!(device.calls(), ["watch true"]);
    mgr.remove_test_peer(A).await;
    mgr.refresh_device_watch().await;
    assert_eq!(device.calls(), ["watch true"]);
    mgr.remove_test_peer(B).await;
    mgr.refresh_device_watch().await;
    assert_eq!(device.calls(), ["watch true", "watch false"]);
}

#[tokio::test]
async fn a_copied_text_reaches_only_devices_with_clipboard_on() {
    let (mgr, device, _dir) = core(RecordingDevice::default()).await;
    let mut a = connect(&mgr, A, "127.0.0.2").await;
    let mut b = connect(&mgr, B, "127.0.0.3").await;
    allow(&mgr, A, "clipboard", true);
    allow(&mgr, B, "clipboard", false);
    device.news().clipboard("copied".into());
    let to_a = sent(&mut a).await;
    let clips = of_type(&to_a, "link.clipboard");
    assert_eq!(clips.len(), 1);
    assert_eq!(clips[0].body["content"], "copied");
    assert!(of_type(&sent(&mut b).await, "link.clipboard").is_empty());
    // The same text again is not news (a peer's own text written here must not echo back).
    device.news().clipboard("copied".into());
    assert!(of_type(&sent(&mut a).await, "link.clipboard").is_empty());
}

#[tokio::test]
async fn battery_lock_torch_dnd_news_become_their_packets() {
    let (mgr, device, _dir) = core(RecordingDevice::default()).await;
    let mut a = connect(&mgr, A, "127.0.0.2").await;
    let mut b = connect(&mgr, B, "127.0.0.3").await;
    allow(&mgr, A, "flashlight", true);
    allow(&mgr, A, "dnd", true);
    allow(&mgr, B, "flashlight", false);
    allow(&mgr, B, "dnd", false);
    sent(&mut a).await;
    sent(&mut b).await;

    *device.battery.lock().unwrap() = Some(Battery { is_charging: false, charge: 10 });
    device.news().battery();
    device.news().battery(); // unchanged: nothing more
    *device.dnd.lock().unwrap() = Some(DndState { enabled: true, granted: true });
    device.news().locked(true);
    device.news().torch(true);
    device.news().dnd();

    let to_a = sent(&mut a).await;
    let battery = of_type(&to_a, "link.battery");
    assert_eq!(battery.len(), 1);
    assert_eq!(battery[0].body["currentCharge"], 10);
    assert_eq!(battery[0].body["isCharging"], false);
    assert_eq!(battery[0].body["thresholdEvent"], 1);
    assert_eq!(of_type(&to_a, "link.lock")[0].body["isLocked"], true);
    assert_eq!(of_type(&to_a, "link.flashlight")[0].body["enabled"], true);
    let dnd = of_type(&to_a, "link.dnd");
    assert_eq!((dnd[0].body["enabled"].clone(), dnd[0].body["granted"].clone()), (true.into(), true.into()));

    // Simple controls: every paired device hears them, its switch notwithstanding (permissions::UNGATED_KEYS).
    let to_b = sent(&mut b).await;
    for kind in ["link.battery", "link.lock", "link.flashlight", "link.dnd"] {
        assert_eq!(of_type(&to_b, kind).len(), 1, "{kind}");
    }
}

#[tokio::test]
async fn volume_and_media_news_are_read_fresh_for_every_device() {
    let (mgr, device, _dir) = core(RecordingDevice::default()).await;
    let mut a = connect(&mgr, A, "127.0.0.2").await;
    let mut b = connect(&mgr, B, "127.0.0.3").await;
    allow(&mgr, A, "systemvolume", true);
    allow(&mgr, A, "mpris", true);
    allow(&mgr, B, "systemvolume", false);
    allow(&mgr, B, "mpris", false);
    sent(&mut a).await;
    sent(&mut b).await;

    *device.sinks.lock().unwrap() = vec![Sink { id: "media".into(), name: "Media".into(), volume: 40, muted: false }];
    *device.sessions.lock().unwrap() = vec![Session { player: "Music".into(), title: "Song".into(), is_playing: true, ..Default::default() }];
    device.news().volume();
    device.news().media();

    let to_a = sent(&mut a).await;
    let volume = of_type(&to_a, "link.systemvolume");
    assert_eq!(volume[0].body["sinkList"][0]["name"], "media");
    assert_eq!(volume[0].body["sinkList"][0]["volume"], 40);
    assert_eq!(of_type(&to_a, "link.mpris")[0].body["title"], "Song");
    // Ungated too (permissions::UNGATED_KEYS): a switch cannot hide them.
    let to_b = sent(&mut b).await;
    assert_eq!(of_type(&to_b, "link.systemvolume").len(), 1);
    assert_eq!(of_type(&to_b, "link.mpris").len(), 1);
}

#[tokio::test]
async fn initial_sync_sends_the_whole_state() {
    let device = RecordingDevice::default();
    *device.battery.lock().unwrap() = Some(Battery { is_charging: true, charge: 80 });
    *device.sinks.lock().unwrap() = vec![Sink { id: "media".into(), name: "Media".into(), volume: 40, muted: false }];
    *device.clipboard.lock().unwrap() = Some("on the phone".into());
    *device.torch.lock().unwrap() = Some(false);
    *device.dnd.lock().unwrap() = Some(DndState { enabled: false, granted: true });
    let (mgr, _device, _dir) = core(device).await;
    let mut a = connect(&mgr, A, "127.0.0.2").await;
    for key in ["systemvolume", "mpris", "clipboard", "flashlight", "dnd"] {
        allow(&mgr, A, key, true);
    }
    sent(&mut a).await;
    mgr.initial_sync(A).await;
    let order: Vec<String> = sent(&mut a)
        .await
        .into_iter()
        .map(|p| p.packet_type)
        .filter(|t| ["link.battery", "link.systemvolume", "link.mpris", "link.clipboard.connect", "link.flashlight", "link.dnd"].contains(&t.as_str()))
        .collect();
    assert_eq!(order, ["link.battery", "link.systemvolume", "link.mpris", "link.clipboard.connect", "link.flashlight", "link.dnd"]);
}

#[tokio::test]
async fn capabilities_add_the_platform_features() {
    let (mgr, _device, _dir) = core(RecordingDevice { features: vec!["flashlight".into(), "dnd".into()], ..Default::default() }).await;
    let keys = mgr.implemented_keys().await;
    assert!(keys.contains(&"flashlight".to_string()) && keys.contains(&"dnd".to_string()));
    assert!(keys.contains(&"fileaccess".to_string()));
    // Without the platform's features, only what the core does by itself.
    let (bare, _d, _dir2) = core(RecordingDevice::default()).await;
    assert!(!bare.implemented_keys().await.contains(&"systemvolume".to_string()));
}

#[tokio::test]
async fn a_throwing_adapter_reads_as_nothing() {
    let (mgr, device, _dir) = core(RecordingDevice::default()).await;
    let mut a = connect(&mgr, A, "127.0.0.2").await;
    sent(&mut a).await;
    device.panic_reads.store(true, std::sync::atomic::Ordering::SeqCst);
    device.news().battery();
    device.news().volume();
    assert!(of_type(&sent(&mut a).await, "link.battery").is_empty());
    // The core is still there for the next change.
    device.panic_reads.store(false, std::sync::atomic::Ordering::SeqCst);
    *device.battery.lock().unwrap() = Some(Battery { is_charging: true, charge: 50 });
    device.news().battery();
    assert_eq!(of_type(&sent(&mut a).await, "link.battery").len(), 1);
}

#[tokio::test]
async fn a_call_left_ringing_while_nobody_watched_does_not_hide_the_next_one() {
    let (mgr, device, _dir) = core(RecordingDevice::default()).await;
    let mut a = connect(&mgr, A, "127.0.0.2").await;
    allow(&mgr, A, "telephony", true);
    device.news().call(CallEvent::Ringing, Some("+100".into()), None, None);
    sent(&mut a).await;
    // The PC drops off while it rings: watching stops, so the end of that call is never seen.
    mgr.remove_test_peer(A).await;
    mgr.refresh_device_watch().await;
    let mut a = connect(&mgr, A, "127.0.0.2").await;
    allow(&mgr, A, "telephony", true);
    sent(&mut a).await;
    device.news().call(CallEvent::Ringing, Some("+200".into()), None, None);
    let calls = sent(&mut a).await;
    let ring = of_type(&calls, "link.telephony");
    assert_eq!(ring.len(), 1);
    assert_eq!((ring[0].body["event"].clone(), ring[0].body["phoneNumber"].clone()), ("ringing".into(), "+200".into()));
}

#[tokio::test]
async fn a_peer_connecting_hears_the_clipboard_copied_while_it_was_away() {
    let (mgr, device, _dir) = core(RecordingDevice::default()).await;
    let away = format!("copied while away {:?}", std::time::Instant::now());
    *device.clipboard.lock().unwrap() = Some(away.clone());
    let mut a = connect(&mgr, A, "127.0.0.2").await;
    allow(&mgr, A, "clipboard", true);
    sent(&mut a).await;
    mgr.initial_sync(A).await;
    let got = sent(&mut a).await;
    assert_eq!(of_type(&got, "link.clipboard.connect")[0].body["content"], away.as_str());
}

#[tokio::test]
async fn a_quick_connect_and_disconnect_leave_watching_off() {
    let (mgr, device, _dir) = core(RecordingDevice { slow_locked: Some(Duration::from_millis(200)), ..Default::default() }).await;
    let _rx = mgr.insert_test_peer(A, "127.0.0.2").await;
    let first = {
        let mgr = mgr.clone();
        tokio::spawn(async move { mgr.refresh_device_watch().await })
    };
    tokio::time::sleep(Duration::from_millis(30)).await;
    mgr.remove_test_peer(A).await;
    mgr.refresh_device_watch().await;
    first.await.unwrap();
    assert_eq!(device.calls(), ["watch true", "watch false"]);
}

// Video through the platform's `Video` adapter (core/platform): the core runs the WebRTC session and decides
// keyframes and bitrates; the adapter only captures and encodes.

use std::sync::atomic::AtomicU32;
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::Value;
use tokio::sync::mpsc;

use super::helpers::{RecordingVideo, TempDir};
use crate::core::platform::{Platform, VideoSource};
use crate::core::rtc_share::{self, Steering, Viewer};
use crate::core::transport::DeviceManager;

async fn core(video: RecordingVideo) -> (Arc<DeviceManager>, Arc<RecordingVideo>, TempDir) {
    let dir = TempDir::new("video");
    let mgr = super::helpers::manager_in(dir.path());
    let video = Arc::new(video);
    mgr.set_platform(Platform { video: video.clone(), ..Platform::default() });
    (mgr, video, dir)
}

/// A session streaming `source` to a guest viewer whose signalling comes back on the receiver.
fn share(mgr: &Arc<DeviceManager>, source: VideoSource) -> (tokio::task::JoinHandle<()>, mpsc::UnboundedReceiver<Value>, mpsc::UnboundedSender<rtc_share::Signal>) {
    let (out, viewer_rx) = mpsc::unbounded_channel();
    let (signals, signals_rx) = mpsc::unbounded_channel();
    let viewer = Viewer::Guest { name: "test".into(), signals: out };
    let task = tokio::spawn(rtc_share::run(mgr.clone(), viewer, source, Arc::new(AtomicU32::new(0)), None, signals_rx, None));
    (task, viewer_rx, signals)
}

async fn wait_for(what: &str, mut done: impl FnMut() -> bool) {
    for _ in 0..200 {
        if done() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    panic!("timed out waiting for {what}");
}

async fn next_type(rx: &mut mpsc::UnboundedReceiver<Value>) -> String {
    let body = tokio::time::timeout(Duration::from_secs(10), rx.recv()).await.expect("no signal").expect("closed");
    body["type"].as_str().unwrap_or_default().to_string()
}

const SCREEN: VideoSource = VideoSource::Screen { extended: false };

#[test]
fn steering_asks_for_a_keyframe_when_the_viewer_does() {
    let t0 = Instant::now();
    let mut s = Steering::new(t0);
    // Within the request gap the first ask waits; after it, it is answered once.
    assert!(!s.keyframe(t0 + Duration::from_millis(100), false, true, false));
    assert!(s.keyframe(t0 + Duration::from_millis(300), false, true, false));
    assert!(!s.keyframe(t0 + Duration::from_millis(400), false, true, false));
    // A dropped picture needs one at once.
    assert!(s.keyframe(t0 + Duration::from_millis(410), false, false, true));
}

#[test]
fn steering_makes_keyframes_at_the_interval() {
    let t0 = Instant::now();
    let mut s = Steering::new(t0);
    // Every second while the viewer connects.
    assert!(!s.keyframe(t0 + Duration::from_millis(900), false, false, false));
    assert!(s.keyframe(t0 + Duration::from_millis(1000), false, false, false));
    // Later every 3 s without feedback, every 30 s with it.
    let later = t0 + Duration::from_secs(20);
    assert!(s.keyframe(later, false, false, false));
    assert!(!s.keyframe(later + Duration::from_millis(2900), false, false, false));
    assert!(s.keyframe(later + Duration::from_secs(3), false, false, false));
    let settled = later + Duration::from_secs(3);
    assert!(s.settled(settled, true) && !s.settled(t0, true) && !s.settled(settled, false));
    assert!(!s.keyframe(settled + Duration::from_secs(29), true, false, false));
    assert!(s.keyframe(settled + Duration::from_secs(30), true, false, false));
    assert_eq!(s.next_check(settled + Duration::from_secs(30), true, false), settled + Duration::from_secs(60));
}

#[test]
fn steering_follows_only_real_bitrate_changes() {
    let mut s = Steering::new(Instant::now());
    assert_eq!(s.bitrate(8_000_000, (1920, 1080)), Some(8_000_000));
    assert_eq!(s.bitrate(8_100_000, (1920, 1080)), None);
    assert_eq!(s.bitrate(7_000_000, (1920, 1080)), Some(7_000_000));
    // A new size always gets its bitrate (the encoder starts over).
    assert_eq!(s.bitrate(7_000_000, (1280, 720)), Some(7_000_000));
}

#[tokio::test]
async fn a_refused_start_tells_the_viewer_and_stops_nothing() {
    let video = RecordingVideo { refuse: std::sync::Mutex::new(Some("consent_denied".into())), ..Default::default() };
    let (mgr, video, _dir) = core(video).await;
    let (task, mut viewer, _signals) = share(&mgr, SCREEN);
    assert_eq!(next_type(&mut viewer).await, "denied");
    tokio::time::timeout(Duration::from_secs(5), task).await.expect("session still running").unwrap();
    assert!(video.calls().iter().all(|c| !c.starts_with("stop")), "{:?}", video.calls());
}

#[tokio::test]
async fn another_start_failure_ends_quietly() {
    let video = RecordingVideo { refuse: std::sync::Mutex::new(Some("unsupported".into())), ..Default::default() };
    let (mgr, _video, _dir) = core(video).await;
    let (task, mut viewer, _signals) = share(&mgr, SCREEN);
    tokio::time::timeout(Duration::from_secs(5), task).await.expect("session still running").unwrap();
    assert!(viewer.try_recv().is_err(), "the viewer was told something");
}

#[tokio::test]
async fn the_adapter_ending_ends_the_session() {
    let (mgr, video, _dir) = core(RecordingVideo::default()).await;
    let (task, mut viewer, _signals) = share(&mgr, SCREEN);
    wait_for("the stream", || video.last().is_some()).await;
    let (id, _, input) = video.last().unwrap();
    assert_eq!(next_type(&mut viewer).await, "webrtc_offer");
    input.end("stopped".into());
    assert_eq!(next_type(&mut viewer).await, "stop");
    tokio::time::timeout(Duration::from_secs(5), task).await.expect("session still running").unwrap();
    wait_for("the stop", || video.calls().contains(&format!("stop {id}"))).await;
    // Nothing more is taken.
    assert!(!input.push(vec![0, 0, 0, 1]));
    assert_eq!(video.calls().iter().filter(|c| c.starts_with("stop")).count(), 1);
}

#[tokio::test]
async fn a_replaced_session_stops_its_stream_once() {
    let (mgr, video, _dir) = core(RecordingVideo::default()).await;
    let (task, _viewer, _signals) = share(&mgr, SCREEN);
    wait_for("the stream", || video.last().is_some()).await;
    let (id, _, input) = video.last().unwrap();
    task.abort();
    let _ = task.await;
    wait_for("the stop", || video.calls().contains(&format!("stop {id}"))).await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(video.calls().iter().filter(|c| c.starts_with("stop")).count(), 1);
    assert!(!input.push(vec![0, 0, 0, 1]), "push after stop must report the end");
}

#[tokio::test]
async fn screen_and_camera_streams_get_their_own_ids() {
    let (mgr, video, _dir) = core(RecordingVideo::default()).await;
    let (_a, _va, _sa) = share(&mgr, SCREEN);
    let (_b, _vb, _sb) = share(&mgr, VideoSource::Camera { front: true });
    wait_for("both streams", || video.inputs.lock().unwrap().len() == 2).await;
    let inputs = video.inputs.lock().unwrap();
    assert_ne!(inputs[0].0, inputs[1].0);
    let sources: Vec<_> = inputs.iter().map(|(_, s, _)| *s).collect();
    assert!(sources.contains(&SCREEN) && sources.contains(&VideoSource::Camera { front: true }));
}

#[tokio::test]
async fn the_viewers_screen_size_limits_the_stream() {
    let (mgr, video, _dir) = core(RecordingVideo::default()).await;
    let (_task, _viewer, _signals) = share(&mgr, SCREEN);
    wait_for("the stream", || video.last().is_some()).await;
    // No viewport given: full HD by its long and short edges.
    assert!(video.calls()[0].ends_with("1920x1080"), "{:?}", video.calls());
}

// Hosting on a phone: its user starts sharing (the in-app dialog, then the system's consent); a request only
// reaches the UI, and only from a device that may ask.

const A: &str = "phone-video-a-0123456789abcdef0123";
const B: &str = "phone-video-b-0123456789abcdef0123";

async fn phone() -> (Arc<DeviceManager>, Arc<RecordingVideo>, TempDir) {
    core(RecordingVideo { asks: true, ..Default::default() }).await
}

fn allow(mgr: &DeviceManager, device: &str, key: &str) {
    mgr.permissions().lock().unwrap().merge(&serde_json::json!({ device: { key: true } }), &[device.to_string()], true);
}

fn signal(body: Value) -> crate::core::packet::LinkPacket {
    crate::core::packet::LinkPacket::new("link.remotecontrol.signal", body)
}

fn starts(video: &RecordingVideo) -> usize {
    video.calls().iter().filter(|c| c.starts_with("start")).count()
}

#[tokio::test]
async fn a_request_without_permission_is_denied_without_asking() {
    let (mgr, video, _dir) = phone().await;
    // Consumed here (answered "denied"), so the UI never shows a dialog for it.
    assert!(mgr.handle_host_packet(A, &signal(serde_json::json!({ "type": "request" }))).await);
    assert_eq!(starts(&video), 0);
}

#[tokio::test]
async fn on_a_phone_a_request_goes_to_the_ui_and_starts_nothing() {
    let (mgr, video, _dir) = phone().await;
    allow(&mgr, A, "remotecontrol");
    assert!(!mgr.handle_host_packet(A, &signal(serde_json::json!({ "type": "request" }))).await);
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(starts(&video), 0);
}

#[tokio::test]
async fn a_camera_request_needs_the_camera_switch() {
    let (mgr, _video, _dir) = phone().await;
    allow(&mgr, A, "remotecontrol");
    let camera = serde_json::json!({ "type": "request", "source": "camera", "facing": "back" });
    assert!(mgr.handle_host_packet(A, &signal(camera.clone())).await, "remote control alone let a camera request through");
    allow(&mgr, A, "camera");
    assert!(!mgr.handle_host_packet(A, &signal(camera)).await);
}

#[tokio::test]
async fn hosting_needs_the_devices_permission() {
    let (mgr, video, _dir) = phone().await;
    assert!(!mgr.host_stream(A, SCREEN).await);
    assert!(!mgr.host_stream(A, VideoSource::Camera { front: true }).await);
    assert_eq!(starts(&video), 0);
}

#[tokio::test]
async fn hosting_starts_resumes_and_refuses_a_second_device() {
    let (mgr, video, _dir) = phone().await;
    allow(&mgr, A, "remotecontrol");
    allow(&mgr, B, "remotecontrol");
    // A is connected, so its session lives on after the offer.
    let (_a_packets, _) = mgr.insert_test_peer(A, "127.0.0.2").await;
    assert!(mgr.host_stream(A, SCREEN).await);
    // The device already watching resumes without a second consent.
    assert!(mgr.host_stream(A, SCREEN).await);
    assert!(!mgr.host_stream(B, SCREEN).await);
    assert_eq!(starts(&video), 1, "{:?}", video.calls());
    // While A watches, B's request never reaches the UI. B's stop ends nothing here, but the UI hears it: B may be
    // a PC this phone watches, ending its own stream.
    assert!(mgr.handle_host_packet(B, &signal(serde_json::json!({ "type": "request" }))).await);
    assert!(!mgr.handle_host_packet(B, &signal(serde_json::json!({ "type": "stop" }))).await);
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(video.calls().iter().all(|c| !c.starts_with("stop")), "{:?}", video.calls());
    // A's stop ends it, and the UI hears of it.
    assert!(!mgr.handle_host_packet(A, &signal(serde_json::json!({ "type": "stop" }))).await);
    wait_for("the stop", || video.calls().iter().any(|c| c.starts_with("stop"))).await;
}

#[tokio::test]
async fn a_refused_consent_reports_not_granted() {
    let (mgr, video, _dir) = phone().await;
    allow(&mgr, A, "remotecontrol");
    *video.refuse.lock().unwrap() = Some("consent_denied".into());
    assert!(!mgr.host_stream(A, SCREEN).await);
    // Nothing is left running: the next try asks again.
    *video.refuse.lock().unwrap() = None;
    assert!(mgr.host_stream(A, SCREEN).await);
}

#[tokio::test]
async fn hosting_the_camera_passes_the_facing_and_stopping_ends_it() {
    let (mgr, video, _dir) = phone().await;
    allow(&mgr, A, "camera");
    assert!(mgr.host_stream(A, VideoSource::Camera { front: false }).await);
    assert_eq!(video.last().unwrap().1, VideoSource::Camera { front: false });
    mgr.stop_hosted_streams().await;
    wait_for("the stop", || video.calls().iter().any(|c| c.starts_with("stop"))).await;
}

// A viewer's taps on a phone: only into the screen that phone's user chose to share with that viewer.

#[tokio::test]
async fn a_phone_takes_taps_only_from_the_viewer_of_its_shared_screen() {
    let dir = TempDir::new("video-taps");
    let mgr = super::helpers::manager_in(dir.path());
    let video = Arc::new(RecordingVideo { asks: true, ..Default::default() });
    let controls = Arc::new(super::helpers::RecordingControls::default());
    mgr.set_platform(Platform { video: video.clone(), controls: controls.clone(), ..Platform::default() });
    for (device, key) in [(A, "remotecontrol"), (A, "camera"), (B, "remotecontrol")] {
        allow(&mgr, device, key);
    }
    let (_a, _) = mgr.insert_test_peer(A, "127.0.0.2").await;
    let tap = || crate::core::packet::LinkPacket::new("link.remotecontrol.input", serde_json::json!({ "action": "tap", "x": 0.5, "y": 0.5 }));
    let taps = || controls.events.lock().unwrap().len();

    // The switch alone: nothing is being shared.
    mgr.handle_host_packet(A, &tap()).await;
    assert_eq!(taps(), 0, "a tap landed with nothing shared");
    // A camera has no screen to steer.
    assert!(mgr.host_stream(A, VideoSource::Camera { front: true }).await);
    mgr.handle_host_packet(A, &tap()).await;
    assert_eq!(taps(), 0, "a tap landed during a camera stream");
    mgr.stop_hosted_streams().await;
    // The screen shared with A: A's taps land, B's do not.
    assert!(mgr.host_stream(A, SCREEN).await);
    mgr.handle_host_packet(B, &tap()).await;
    assert_eq!(taps(), 0, "another device's tap landed");
    mgr.handle_host_packet(A, &tap()).await;
    assert!(taps() > 0, "the viewer's tap did not land");
}


// Review fixes.

async fn pair(mgr: &DeviceManager, device: &str) {
    mgr.stores.trust_store.write().await.pair(crate::core::trust::TrustedDevice {
        device_id: device.to_string(),
        device_name: device.to_string(),
        cert_pem: String::new(),
        paired_at: 0,
        ip_address: None,
        tailscale_ip: None,
        device_type: None,
    });
}

#[tokio::test]
async fn no_tap_lands_while_the_user_is_still_deciding() {
    let dir = TempDir::new("video-deciding");
    let mgr = super::helpers::manager_in(dir.path());
    let (decide, decided) = std::sync::mpsc::channel();
    let video = Arc::new(RecordingVideo { asks: true, hold: std::sync::Mutex::new(Some(decided)), ..Default::default() });
    let controls = Arc::new(super::helpers::RecordingControls::default());
    mgr.set_platform(Platform { video: video.clone(), controls: controls.clone(), ..Platform::default() });
    allow(&mgr, A, "remotecontrol");
    let (_a, _) = mgr.insert_test_peer(A, "127.0.0.2").await;
    let hosting = { let mgr = mgr.clone(); tokio::spawn(async move { mgr.host_stream(A, SCREEN).await }) };
    tokio::time::sleep(Duration::from_millis(100)).await;
    let tap = crate::core::packet::LinkPacket::new("link.remotecontrol.input", serde_json::json!({ "action": "tap", "x": 0.5, "y": 0.5 }));
    // The consent dialog is up: a tap now could answer it.
    mgr.handle_host_packet(A, &tap).await;
    assert_eq!(controls.events.lock().unwrap().len(), 0, "a tap landed on the consent dialog");
    decide.send(()).unwrap();
    assert!(hosting.await.unwrap());
    mgr.handle_host_packet(A, &tap).await;
    assert!(!controls.events.lock().unwrap().is_empty());
}

#[tokio::test]
async fn a_viewer_that_never_answers_lets_the_stream_go() {
    let (mgr, video, _dir) = phone().await;
    allow(&mgr, A, "remotecontrol");
    let (_a, _) = mgr.insert_test_peer(A, "127.0.0.2").await;
    assert!(mgr.host_stream(A, SCREEN).await);
    // No answer ever comes: the projection, encoder and wake lock must not run on.
    wait_for_secs("the stop", 10, || video.calls().iter().any(|c| c.starts_with("stop"))).await;
}

#[tokio::test]
async fn an_encoder_failure_ends_quietly_so_the_viewer_asks_again() {
    let (mgr, video, _dir) = core(RecordingVideo::default()).await;
    let (task, mut viewer, _signals) = share(&mgr, SCREEN);
    wait_for("the stream", || video.last().is_some()).await;
    assert_eq!(next_type(&mut viewer).await, "webrtc_offer");
    video.last().unwrap().2.failed("no H.264 encoder".into());
    tokio::time::timeout(Duration::from_secs(5), task).await.expect("session still running").unwrap();
    // No "stop": the viewer keeps asking, and its next request finds the encoder missing (the download prompt).
    assert!(viewer.try_recv().is_err(), "the viewer was told to stop");
}

#[tokio::test]
async fn turning_the_camera_switch_off_ends_the_camera_stream_only() {
    let (mgr, video, _dir) = phone().await;
    pair(&mgr, A).await;
    allow(&mgr, A, "camera");
    allow(&mgr, A, "remotecontrol");
    let (_a, _) = mgr.insert_test_peer(A, "127.0.0.2").await;
    assert!(mgr.host_stream(A, VideoSource::Camera { front: true }).await);
    // Remote control off: the camera is not remote control.
    mgr.set_permissions(serde_json::json!({ A: { "remotecontrol": false } }), true).await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(video.calls().iter().all(|c| !c.starts_with("stop")), "{:?}", video.calls());
    mgr.set_permissions(serde_json::json!({ A: { "camera": false } }), true).await;
    wait_for("the stop", || video.calls().iter().any(|c| c.starts_with("stop"))).await;
}

#[tokio::test]
async fn asking_for_the_other_source_switches_to_it() {
    let (mgr, video, _dir) = phone().await;
    allow(&mgr, A, "camera");
    allow(&mgr, A, "remotecontrol");
    let (_a, _) = mgr.insert_test_peer(A, "127.0.0.2").await;
    assert!(mgr.host_stream(A, VideoSource::Camera { front: true }).await);
    assert!(mgr.host_stream(A, SCREEN).await);
    assert_eq!(video.last().unwrap().1, SCREEN, "{:?}", video.calls());
    wait_for("the camera's stop", || video.calls().iter().any(|c| c.starts_with("stop"))).await;
}

async fn wait_for_secs(what: &str, secs: u64, mut done: impl FnMut() -> bool) {
    for _ in 0..secs * 40 {
        if done() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    panic!("timed out waiting for {what}");
}

async fn next_signal(rx: &mut mpsc::Receiver<crate::core::packet::LinkPacket>) -> Option<String> {
    let deadline = Instant::now() + Duration::from_secs(2);
    while let Ok(Some(p)) = tokio::time::timeout(deadline.saturating_duration_since(Instant::now()), rx.recv()).await {
        if p.packet_type == "link.remotecontrol.signal" {
            return p.body["type"].as_str().map(str::to_string);
        }
    }
    None
}

#[tokio::test]
async fn a_second_viewer_is_told_no_at_once() {
    let (mgr, _video, _dir) = phone().await;
    allow(&mgr, A, "remotecontrol");
    allow(&mgr, B, "remotecontrol");
    let (_a_packets, _) = mgr.insert_test_peer(A, "127.0.0.2").await;
    let (mut b_packets, _) = mgr.insert_test_peer(B, "127.0.0.3").await;
    assert!(mgr.host_stream(A, SCREEN).await);
    assert!(mgr.handle_host_packet(B, &signal(serde_json::json!({ "type": "request" }))).await);
    assert_eq!(next_signal(&mut b_packets).await.as_deref(), Some("denied"), "B must not wait out its 45 s timeout");
}

#[tokio::test]
async fn a_camera_request_to_a_pc_is_refused() {
    let (mgr, video, _dir) = core(RecordingVideo::default()).await;
    allow(&mgr, A, "remotecontrol");
    allow(&mgr, A, "camera");
    let (mut a_packets, _) = mgr.insert_test_peer(A, "127.0.0.2").await;
    let camera = serde_json::json!({ "type": "request", "source": "camera", "facing": "back" });
    assert!(mgr.handle_host_packet(A, &signal(camera)).await, "a PC has no camera to share; the UI has nothing to show");
    assert_eq!(next_signal(&mut a_packets).await.as_deref(), Some("denied"));
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(starts(&video), 0, "the screen must not be shared in its place");
}

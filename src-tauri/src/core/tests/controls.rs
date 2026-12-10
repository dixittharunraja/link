// The phone as the receiving end of input (core/platform Controls): the core injects through the host's
// adapter; a guest learns what kind of device it joined.

use std::sync::Arc;

use super::helpers::{RecordingControls, TempDir};
use crate::core::input_line::InputEvent;
use crate::core::platform::Platform;
use crate::core::transport::DeviceManager;

const PHONE: &str = "phone-controls-0123456789abcdef01";

async fn manager(label: &str) -> (Arc<DeviceManager>, tokio::sync::mpsc::Receiver<crate::core::packet::LinkPacket>, TempDir) {
    let dir = TempDir::new(label);
    let mgr = super::helpers::manager_in(dir.path());
    let (rx, _token) = mgr.insert_test_peer(PHONE, "10.0.0.7").await;
    (mgr, rx, dir)
}

#[tokio::test]
async fn a_throwing_controls_call_is_not_a_panic() {
    let (mgr, _rx, _dir) = manager("controls-panic").await;
    let controls = Arc::new(RecordingControls::default());
    controls.panic_first.store(true, std::sync::atomic::Ordering::SeqCst);
    mgr.set_platform(Platform { controls: controls.clone(), ..Platform::default() });
    mgr.effects().input(&mgr, "move 1 2");
    mgr.effects().input(&mgr, "move 3 4");
    assert_eq!(*controls.events.lock().unwrap(), vec![InputEvent::Move { dx: 3.0, dy: 4.0 }]);
}

#[tokio::test]
async fn a_throwing_presenter_call_is_not_a_panic() {
    let (mgr, _rx, _dir) = manager("controls-presenter-panic").await;
    let controls = Arc::new(RecordingControls::default());
    mgr.set_platform(Platform { controls: controls.clone(), ..Platform::default() });
    controls.panic_first.store(true, std::sync::atomic::Ordering::SeqCst);
    mgr.effects().presenter_move(&mgr, 0.1, 0.1);
    controls.panic_first.store(true, std::sync::atomic::Ordering::SeqCst);
    mgr.effects().presenter_stop(&mgr);
    controls.panic_first.store(true, std::sync::atomic::Ordering::SeqCst);
    assert_eq!(mgr.screen_size(), None);
}

#[tokio::test]
async fn typed_text_reaches_the_platform_whole() {
    let (mgr, _rx, _dir) = manager("controls-text").await;
    let controls = Arc::new(RecordingControls::default());
    mgr.set_platform(Platform { controls: controls.clone(), ..Platform::default() });
    mgr.effects().text(&mgr, "hello, wörld");
    mgr.effects().text(&mgr, &"x".repeat(10_000));
    let events = controls.events.lock().unwrap();
    assert_eq!(events[0], InputEvent::Text { text: "hello, wörld".into() });
    assert!(matches!(&events[1], InputEvent::Text { text } if text.chars().count() == crate::core::input_line::MAX_TEXT));
}

#[test]
fn a_guest_is_told_the_hosts_real_device_type() {
    let admitted = crate::core::input_guest::admitted_message("touchpad", "tok", "phone");
    assert_eq!(admitted["hostDeviceType"], "phone");
    assert_eq!(admitted["inputToken"], "tok");
}

#[test]
fn a_phone_host_refuses_a_screen_extending_guest() {
    use crate::core::input_guest::refusal;
    assert_eq!(refusal("extendscreen", "phone", true).map(|r| r.0), Some(4011));
    assert_eq!(refusal("extendscreen", "desktop", false), None);
    assert_eq!(refusal("touchpad", "tv", true), None);
    // A device whose user starts sharing (a phone) is never viewed or steered through the guest socket: that would
    // skip its user's choice and open the system's consent dialog for the guest.
    assert_eq!(refusal("remotecontrol", "phone", true).map(|r| r.0), Some(4012));
    assert_eq!(refusal("remotecontrol", "desktop", false), None);
}

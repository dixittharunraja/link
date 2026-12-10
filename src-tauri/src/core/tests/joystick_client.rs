// A phone as a game controller for another device, end to end over loopback (core/joystick_client.rs): it
// joins the host's joystick server, is handed a pad and a token, its state reaches the host's pad, the host's
// rumble vibrates it, and leaving unplugs the pad.

use std::sync::Arc;
use std::time::Duration;

use serde_json::json;

use super::helpers::{RecordingControls, TempDir};
use crate::core::platform::Platform;
use crate::core::plugins::gamepad::{Command, Gamepads};
use crate::core::transport::DeviceManager;
use crate::core::trust::TrustedDevice;

async fn core(label: &str) -> (Arc<DeviceManager>, Arc<RecordingControls>, TempDir) {
    let dir = TempDir::new(label);
    let mgr = super::helpers::manager_in(dir.path());
    let controls = Arc::new(RecordingControls::default());
    mgr.set_platform(Platform { controls: controls.clone(), ..Platform::default() });
    (mgr, controls, dir)
}

/// A phone paired with a host whose joystick server listens on a free port, the phone's switch on.
/// The host's pads record what they are handed.
async fn phone_and_host(label: &str) -> (Arc<DeviceManager>, Arc<RecordingControls>, Arc<DeviceManager>, Pads, u16, (TempDir, TempDir)) {
    let (phone, phone_controls, a) = core(&format!("{label}-phone")).await;
    let (host, _, b) = core(&format!("{label}-host")).await;
    let (pads, received) = Gamepads::recording();
    host.use_test_pads(pads);
    let id = &phone.identity;
    host.stores.trust_store.write().await.pair(TrustedDevice {
        device_id: id.device_id.clone(),
        device_name: id.device_name.clone(),
        cert_pem: id.cert_pem.clone(),
        paired_at: 0,
        ip_address: None,
        tailscale_ip: None,
        device_type: None,
    });
    host.stores.permission_store.lock().unwrap().merge(&json!({ id.device_id.clone(): { "joystick": true } }), std::slice::from_ref(&id.device_id), true);
    let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    host.serve_joystick_on(port).await.expect("the host listens");
    (phone, phone_controls, host, Pads { received, seen: Vec::new() }, port, (a, b))
}

/// What the host's pads were handed so far.
struct Pads {
    received: std::sync::mpsc::Receiver<Command>,
    seen: Vec<Command>,
}

impl Pads {
    async fn until(&mut self, what: &str, done: impl Fn(&[Command]) -> bool) -> Vec<Command> {
        for _ in 0..300 {
            self.seen.extend(self.received.try_iter());
            if done(&self.seen) {
                return self.seen.clone();
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("timed out waiting for {what}");
    }
}

async fn until(what: &str, mut done: impl FnMut() -> bool) {
    for _ in 0..300 {
        if done() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("timed out waiting for {what}");
}

#[tokio::test]
async fn a_controller_joins_a_host_and_its_state_reaches_the_pad() {
    let (phone, _, host, mut pads, port, _dirs) = phone_and_host("js-join").await;
    phone.join_joystick_at("127.0.0.1", port, "My Phone").await.unwrap();
    until("admission", || phone.joystick_client_token().is_some()).await;
    let token = phone.joystick_client_token().unwrap();
    assert!(host.joystick_tokens().contains(&token), "the host issued it");
    host.handle_input_line("127.0.0.1", &token, &crate::core::joystick_client::state_line(10, -20, 30, -40, 50, 60, 7, 0, 0)).await;
    let pads = pads.until("the report", |seen| seen.iter().any(|c| matches!(c, Command::Report { .. }))).await;
    assert_eq!(pads[0], Command::Plug(0));
    assert!(pads.contains(&Command::Report { slot: 0, lx: 10, ly: -20, rx: 30, ry: -40, lt: 50, rt: 60, buttons: 7, turbo: 0, rate: 0 }), "{pads:?}");
}

#[tokio::test]
async fn rumble_from_the_host_vibrates_the_phone() {
    let (phone, phone_controls, host, _, port, _dirs) = phone_and_host("js-rumble").await;
    phone.join_joystick_at("127.0.0.1", port, "My Phone").await.unwrap();
    until("admission", || phone.joystick_client_token().is_some()).await;
    host.joystick_rumble(crate::core::plugins::gamepad::Rumble { slot: 0, large: 200, small: 90 }).await;
    host.joystick_rumble(crate::core::plugins::gamepad::Rumble { slot: 0, large: 0, small: 0 }).await;
    until("two vibrations", || phone_controls.vibrations.lock().unwrap().len() >= 2).await;
    assert_eq!(phone_controls.vibrations.lock().unwrap()[..2], [(200, 60_000), (0, 0)]);
}

#[tokio::test]
async fn a_state_before_admission_is_not_sent() {
    let (phone, _, _dir) = core("js-early").await;
    assert!(phone.send_joystick_state(0, 0, 0, 0, 0, 0, 0, 0, 0).await.is_err());
}

#[tokio::test]
async fn bye_closes_the_session_and_forgets_the_token() {
    let (phone, _, _host, mut pads, port, _dirs) = phone_and_host("js-bye").await;
    phone.join_joystick_at("127.0.0.1", port, "My Phone").await.unwrap();
    until("admission", || phone.joystick_client_token().is_some()).await;
    phone.leave_joystick().await;
    assert!(phone.joystick_client_token().is_none());
    pads.until("the unplug", |seen| seen.contains(&Command::Unplug(0))).await;
}

#[test]
fn a_state_is_one_js_line() {
    assert_eq!(crate::core::joystick_client::state_line(1, -2, 3, -4, 5, 6, 4095, 0, 0), "js 1 -2 3 -4 5 6 4095");
}

#[test]
fn turbo_adds_its_buttons_and_rate_to_the_line() {
    assert_eq!(crate::core::joystick_client::state_line(0, 0, 0, 0, 0, 0, 256, 768, 10), "js 0 0 0 0 0 0 256 768 10");
}

#[tokio::test]
async fn a_turbo_line_reaches_the_pad_with_its_turbo_buttons() {
    let (phone, _, host, mut pads, port, _dirs) = phone_and_host("js-turbo").await;
    phone.join_joystick_at("127.0.0.1", port, "My Phone").await.unwrap();
    until("admission", || phone.joystick_client_token().is_some()).await;
    let token = phone.joystick_client_token().unwrap();
    host.handle_input_line("127.0.0.1", &token, "js 0 0 0 0 0 0 256 768 10").await;
    let pads = pads.until("the report", |seen| seen.iter().any(|c| matches!(c, Command::Report { .. }))).await;
    assert!(pads.contains(&Command::Report { slot: 0, lx: 0, ly: 0, rx: 0, ry: 0, lt: 0, rt: 0, buttons: 256, turbo: 768, rate: 10 }), "{pads:?}");
}

#[test]
fn turbo_presses_and_releases_only_its_held_buttons() {
    use crate::core::plugins::gamepad::turbo_buttons;
    use std::time::Duration;
    // A (256) and B (512) held, only A on turbo, 10 a second: down for 0-49 ms, up for 50-99 ms.
    let held = 256 | 512;
    assert_eq!(turbo_buttons(held, 256, 10, Duration::from_millis(0)), held, "the first press lands at once");
    assert_eq!(turbo_buttons(held, 256, 10, Duration::from_millis(60)), 512, "A is released, B stays held");
    assert_eq!(turbo_buttons(held, 256, 10, Duration::from_millis(110)), held);
    assert_eq!(turbo_buttons(held, 256, 0, Duration::from_millis(60)), held, "no rate: no turbo");
    assert_eq!(turbo_buttons(512, 256, 10, Duration::from_millis(60)), 512, "a turbo button not held stays up");
}

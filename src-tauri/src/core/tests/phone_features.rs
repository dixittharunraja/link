// What a phone does for its paired devices (core/handlers/phone.rs, core/mirror.rs): commands behind their
// switches, notifications mirrored by their visibility, and its calls.

use std::sync::Arc;
use std::time::Duration;

use serde_json::json;

use super::helpers::{allow, connect, sent, RecordingDevice, TempDir};
use crate::core::mirror::{looks_like_one_time_code, mirror_mode, Mirror};
use crate::core::packet::LinkPacket;
use crate::core::platform::{CallEvent, Platform, PhoneApp, PhoneNotification};
use crate::core::transport::DeviceManager;

const A: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const B: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const SECRET: i32 = -1;
const PRIVATE: i32 = 0;
const PUBLIC: i32 = 1;
const NO_OVERRIDE: i32 = -1000;

async fn core(device: RecordingDevice) -> (Arc<DeviceManager>, Arc<RecordingDevice>, TempDir) {
    let dir = TempDir::new("phone");
    let mgr = super::helpers::manager_in(dir.path());
    let device = Arc::new(device);
    mgr.set_platform(Platform { device: device.clone(), ..Platform::default() });
    mgr.start_device_news();
    (mgr, device, dir)
}

fn of_type(packets: Vec<LinkPacket>, kind: &str) -> Vec<LinkPacket> {
    packets.into_iter().filter(|p| p.packet_type == kind).collect()
}

fn notification(title: &str, text: &str) -> PhoneNotification {
    PhoneNotification {
        id: "com.chat|1|".into(),
        package: "com.chat".into(),
        app_name: "Chat".into(),
        clearable: true,
        time_ms: 1700000000000,
        title: Some(title.into()),
        text: Some(text.into()),
        big_text: None,
        ticker: None,
        public_title: None,
        public_text: None,
        app_visibility: PRIVATE,
        user_override: NO_OVERRIDE,
        reply_id: None,
        icon_png: Some(vec![1, 2, 3]),
    }
}

#[tokio::test]
async fn each_phone_command_needs_its_switch() {
    let device = RecordingDevice { apps: std::sync::Mutex::new(vec![PhoneApp { package: "com.tv".into(), label: "TV".into(), icon_png: None }]), ..Default::default() };
    let (mgr, device, _dir) = core(device).await;
    let mut a = connect(&mgr, A, "127.0.0.2").await;
    let commands = [
        ("notification", "link.notification.reply", json!({ "requestReplyId": "r1", "message": "hi" }), "reply r1 hi"),
        ("telephony", "link.telephony.request", json!({ "action": "decline" }), "call reject"),
        ("remoteinput", "link.apps.launch", json!({ "package": "com.tv" }), "launch com.tv"),
    ];
    for (key, kind, body, call) in &commands {
        allow(&mgr, A, key, false);
        mgr.handle_host_packet(A, &LinkPacket::new(kind, body.clone())).await;
        assert!(!device.calls().iter().any(|c| c == call), "{kind} acted with {key} off");
        allow(&mgr, A, key, true);
        mgr.handle_host_packet(A, &LinkPacket::new(kind, body.clone())).await;
        assert!(device.calls().iter().any(|c| c == call), "{kind} did not act with {key} on");
    }
    // The app list needs the same switch, and comes back with the icons.
    allow(&mgr, A, "remoteinput", false);
    sent(&mut a).await;
    mgr.handle_host_packet(A, &LinkPacket::new("link.apps.request", json!({}))).await;
    assert!(of_type(sent(&mut a).await, "link.apps.list").is_empty());
    allow(&mgr, A, "remoteinput", true);
    mgr.handle_host_packet(A, &LinkPacket::new("link.apps.request", json!({}))).await;
    let list = of_type(sent(&mut a).await, "link.apps.list");
    assert_eq!(list[0].body["apps"][0]["package"], "com.tv");
    assert_eq!(list[0].body["apps"][0]["label"], "TV");

    // The torch and DND act on a command; a state report from the other side is only shown.
    mgr.handle_host_packet(A, &LinkPacket::new("link.flashlight", json!({ "enabled": true, "isCommand": true }))).await;
    mgr.handle_host_packet(A, &LinkPacket::new("link.dnd", json!({ "enabled": true, "isCommand": true }))).await;
    let shown = mgr.handle_host_packet(A, &LinkPacket::new("link.flashlight", json!({ "enabled": false }))).await;
    assert!(!shown, "a state report goes to the UI");
    let calls = device.calls();
    assert!(calls.contains(&"torch true".to_string()) && calls.contains(&"dnd true".to_string()));
    assert!(!calls.contains(&"torch false".to_string()));
}

#[test]
fn a_one_time_code_is_recognised() {
    assert!(looks_like_one_time_code("Your verification code is 482913"));
    assert!(looks_like_one_time_code("OTP: 4821"));
    assert!(looks_like_one_time_code("Code 113 355 for your login"));
    assert!(!looks_like_one_time_code("See you at six"));
    assert!(!looks_like_one_time_code("Your code is 123456789")); // too long for a code
    assert!(!looks_like_one_time_code("Pay 1,234.50 with code SAVE")); // an amount, not a code
    assert!(!looks_like_one_time_code("Order 4821 shipped")); // no code word
}

#[test]
fn a_notification_is_mirrored_by_its_visibility() {
    assert_eq!(mirror_mode(PRIVATE, NO_OVERRIDE, &["Anna", "See you at six"]), Mirror::Full);
    assert_eq!(mirror_mode(PUBLIC, NO_OVERRIDE, &["Bank", "Your verification code is 482913"]), Mirror::Redacted);
    assert_eq!(mirror_mode(SECRET, NO_OVERRIDE, &["x"]), Mirror::Skip);
    assert_eq!(mirror_mode(PUBLIC, SECRET, &["x"]), Mirror::Skip);
    assert_eq!(mirror_mode(PUBLIC, PRIVATE, &["Anna", "hi"]), Mirror::Redacted);
}

#[tokio::test]
async fn notifications_reach_devices_with_the_switch_redacted_as_needed() {
    let (mgr, device, _dir) = core(RecordingDevice::default()).await;
    let mut a = connect(&mgr, A, "127.0.0.2").await;
    let mut b = connect(&mgr, B, "127.0.0.3").await;
    allow(&mgr, A, "notification", true);
    allow(&mgr, B, "notification", false);
    sent(&mut a).await;
    sent(&mut b).await;

    let mut plain = notification("Anna", "See you at six");
    plain.reply_id = Some("r1".into());
    device.news().notification(plain);
    let got = of_type(sent(&mut a).await, "link.notification");
    let body = &got[0].body;
    assert_eq!((body["id"].clone(), body["appName"].clone(), body["isClearable"].clone()), (json!("com.chat|1|"), json!("Chat"), json!(true)));
    assert_eq!((body["title"].clone(), body["text"].clone(), body["time"].clone()), (json!("Anna"), json!("See you at six"), json!("1700000000000")));
    assert_eq!(body["requestReplyId"], "r1");
    assert!(of_type(sent(&mut b).await, "link.notification").is_empty());

    // A code: the app's public version when it has one, else "Contents hidden".
    let mut code = notification("Bank", "Code 113355 for your login");
    code.public_title = Some("Bank".into());
    code.public_text = Some("New message".into());
    device.news().notification(code);
    device.news().notification(notification("Bank", "Your verification code is 482913"));
    // Secret never leaves the phone.
    let mut secret = notification("x", "y");
    secret.app_visibility = SECRET;
    device.news().notification(secret);
    let got = of_type(sent(&mut a).await, "link.notification");
    assert_eq!(got.len(), 2);
    assert_eq!(got[0].body["text"], "New message");
    assert_eq!((got[1].body["title"].clone(), got[1].body["text"].clone()), (json!("Chat"), json!("Contents hidden")));

    device.news().notification_removed("com.chat|1|".into());
    let cancel = of_type(sent(&mut a).await, "link.notification");
    assert_eq!(cancel[0].body, json!({ "id": "com.chat|1|", "isCancel": true }));
}

#[tokio::test]
async fn an_app_icon_goes_once_per_connection() {
    let (mgr, device, _dir) = core(RecordingDevice::default()).await;
    let mut a = connect(&mgr, A, "127.0.0.2").await;
    allow(&mgr, A, "notification", true);
    sent(&mut a).await;
    device.news().notification(notification("Anna", "one"));
    device.news().notification(notification("Anna", "two"));
    let got = of_type(sent(&mut a).await, "link.notification");
    assert!(got[0].body.get("iconBase64").is_some());
    assert!(got[1].body.get("iconBase64").is_none());
    // A new connection starts over.
    mgr.remove_test_peer(A).await;
    let mut a = connect(&mgr, A, "127.0.0.2").await;
    mgr.initial_sync(A).await;
    sent(&mut a).await;
    device.news().notification(notification("Anna", "three"));
    assert!(of_type(sent(&mut a).await, "link.notification")[0].body.get("iconBase64").is_some());
}

#[tokio::test]
async fn a_call_rings_then_cancels_with_its_last_body() {
    let (mgr, device, _dir) = core(RecordingDevice::default()).await;
    let mut a = connect(&mgr, A, "127.0.0.2").await;
    allow(&mgr, A, "telephony", true);
    sent(&mut a).await;

    device.news().call(CallEvent::Ringing, Some("+100".into()), Some("Anna".into()), Some(vec![9]));
    let ring = of_type(sent(&mut a).await, "link.telephony");
    assert_eq!(ring[0].body, json!({ "event": "ringing", "phoneNumber": "+100", "contactName": "Anna", "iconBase64": "CQ==" }));
    device.news().call(CallEvent::Ended, None, None, None);
    let end = of_type(sent(&mut a).await, "link.telephony");
    assert_eq!(end[0].body, json!({ "event": "ringing", "phoneNumber": "+100", "contactName": "Anna", "isCancel": "true" }));
    // Unanswered: also a missed call, with the ringing number.
    assert_eq!(end[1].body["event"], "missedCall");
    assert_eq!(end[1].body["phoneNumber"], "+100");

    // Answered: talking, then only the cancel.
    device.news().call(CallEvent::Ringing, Some("+200".into()), None, None);
    device.news().call(CallEvent::Talking, None, None, None);
    device.news().call(CallEvent::Ended, None, None, None);
    let got = of_type(sent(&mut a).await, "link.telephony");
    let events: Vec<_> = got.iter().map(|p| (p.body["event"].clone(), p.body.get("isCancel").cloned())).collect();
    assert_eq!(events, [(json!("ringing"), None), (json!("talking"), None), (json!("talking"), Some(json!("true")))]);
    // With no contact, the number stands in for the name.
    assert_eq!(got[1].body["contactName"], "+200");
}

#[tokio::test]
async fn a_ring_without_a_number_waits_for_it() {
    let (mgr, device, _dir) = core(RecordingDevice::default()).await;
    let mut a = connect(&mgr, A, "127.0.0.2").await;
    allow(&mgr, A, "telephony", true);
    sent(&mut a).await;
    device.news().call(CallEvent::Ringing, None, None, None);
    assert!(of_type(sent(&mut a).await, "link.telephony").is_empty(), "nothing before the number or the wait");
    device.news().call(CallEvent::Ringing, Some("+300".into()), None, None);
    let got = of_type(sent(&mut a).await, "link.telephony");
    assert_eq!(got.len(), 1);
    assert_eq!(got[0].body["phoneNumber"], "+300");
    tokio::time::sleep(Duration::from_millis(900)).await;
    assert!(of_type(sent(&mut a).await, "link.telephony").is_empty(), "the wait does not send it again");

    // A hidden number: sent after the wait, with none.
    device.news().call(CallEvent::Ended, None, None, None);
    sent(&mut a).await;
    device.news().call(CallEvent::Ringing, None, None, None);
    tokio::time::sleep(Duration::from_millis(900)).await;
    let got = of_type(sent(&mut a).await, "link.telephony");
    assert_eq!(got.len(), 1);
    assert_eq!(got[0].body, json!({ "event": "ringing" }));
}

#[tokio::test]
async fn a_secret_notification_does_not_use_up_the_apps_icon() {
    let (mgr, device, _dir) = core(RecordingDevice::default()).await;
    let mut a = connect(&mgr, A, "127.0.0.2").await;
    allow(&mgr, A, "notification", true);
    let mut secret = notification("x", "y");
    secret.app_visibility = SECRET;
    device.news().notification(secret);
    device.news().notification(notification("Anna", "hello"));
    let got = of_type(sent(&mut a).await, "link.notification");
    assert_eq!(got.len(), 1);
    assert!(got[0].body.get("iconBase64").is_some(), "the app's first shown notification carries its icon");
}

#[tokio::test]
async fn a_secret_notifications_removal_is_not_forwarded() {
    let (mgr, device, _dir) = core(RecordingDevice::default()).await;
    let mut a = connect(&mgr, A, "127.0.0.2").await;
    allow(&mgr, A, "notification", true);
    let mut secret = notification("x", "y");
    secret.app_visibility = SECRET;
    secret.id = "com.chat|9|".into();
    device.news().notification(secret);
    device.news().notification_removed("com.chat|9|".into());
    assert!(of_type(sent(&mut a).await, "link.notification").is_empty(), "a peer must not learn a secret one existed");
    // One that was shown is still taken away.
    device.news().notification(notification("Anna", "hello"));
    device.news().notification_removed("com.chat|1|".into());
    let got = of_type(sent(&mut a).await, "link.notification");
    assert_eq!(got.last().unwrap().body["isCancel"], true);
}

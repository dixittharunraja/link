// Every per-device switch, enforced through the real dispatch: each packet and UDP input line a feature
// uses goes through handle_host_packet or handle_input_line with the switch off, and nothing may reach
// this PC's effects (input injection, clipboard, commands, media, ringing, toasts, location, screen
// sharing, game controllers); with the switch on, each one does. The effects are recorded instead of
// performed (handlers/effects.rs), so the tests need no desktop and change nothing on the machine.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};
use tokio::sync::mpsc;

use super::helpers::TempDir;
use crate::core::handlers::{self, Effects, Gate};
use crate::core::packet::LinkPacket;
use crate::core::plugins::gamepad;
use crate::core::plugins::location::Unavailable;
use crate::core::platform::{Session, Sink};
use crate::core::transport::DeviceManager;

const PHONE: &str = "phone-dispatch-0123456789abcdef01";

/// Writes down every effect instead of performing it.
#[derive(Clone, Default)]
struct Recorder(Arc<Mutex<Vec<String>>>);

impl Recorder {
    fn note(&self, what: String) {
        self.0.lock().unwrap().push(what);
    }

    fn take(&self) -> Vec<String> {
        std::mem::take(&mut *self.0.lock().unwrap())
    }
}

#[async_trait::async_trait]
impl Effects for Recorder {
    fn input(&self, _: &DeviceManager, line: &str) {
        self.note(format!("input:{line}"));
    }
    fn presenter_move(&self, _: &DeviceManager, dx: f64, dy: f64) {
        self.note(format!("presenter_move {dx} {dy}"));
    }
    fn presenter_stop(&self, _: &DeviceManager) {
        self.note("presenter_stop".into());
    }
    fn text(&self, _: &DeviceManager, text: &str) {
        self.note(format!("text:{text}"));
    }
    fn set_clipboard(&self, _: &DeviceManager, text: &str) {
        self.note(format!("clipboard:{text}"));
    }
    fn run_command(&self, _: &DeviceManager, key: &str) {
        self.note(format!("run:{key}"));
    }
    fn gamepad(&self, _: &DeviceManager, _: gamepad::Command) {
        self.note("gamepad".into());
    }
    async fn media_sessions(&self, _: &DeviceManager) -> Vec<Session> {
        Vec::new()
    }
    async fn media_control(&self, _: &DeviceManager, _: String, action: String) {
        self.note(format!("media:{action}"));
    }
    async fn volume_sinks(&self, _: &DeviceManager) -> Vec<Sink> {
        Vec::new()
    }
    async fn set_volume(&self, _: &DeviceManager, sink: String, percent: u32) {
        self.note(format!("volume:{sink}:{percent}"));
    }
    async fn set_muted(&self, _: &DeviceManager, sink: String, muted: bool) {
        self.note(format!("mute:{sink}:{muted}"));
    }
    async fn lock_screen(&self, _: &DeviceManager) -> bool {
        self.note("lock".into());
        true
    }
    fn ring(&self, _: &DeviceManager, on: bool) {
        self.note(format!("ring:{on}"));
    }
    fn toast(&self, title: &str, _: &str) {
        self.note(format!("toast:{title}"));
    }
    async fn locate(&self, _: &DeviceManager, _: Duration, _: Duration, _: bool) -> Result<Value, Unavailable> {
        self.note("locate".into());
        Err(Unavailable::NoFix)
    }
    async fn share_screen(&self, _: &Arc<DeviceManager>, _: &str, _: &Value) {
        self.note("share".into());
    }
}

/// This PC with one paired, connected phone at `ip`, every switch on as after pairing.
struct Pc {
    mgr: Arc<DeviceManager>,
    effects: Recorder,
    packets: mpsc::Receiver<LinkPacket>,
    ip: String,
    token: String,
    _dir: TempDir,
}

async fn pc(label: &str, ip: &str) -> Pc {
    let dir = TempDir::new(label);
    let mgr = super::helpers::manager_in(dir.path());
    // A PC: it shares its screen on a permitted request.
    mgr.set_platform(crate::core::platform::Platform { video: Arc::new(super::helpers::RecordingVideo::default()), ..Default::default() });
    let effects = Recorder::default();
    assert!(mgr.effects.set(Box::new(effects.clone())).is_ok());
    {
        // Full control, so each test can switch one feature off and see only that feature refused.
        let mut store = mgr.permissions().lock().unwrap();
        store.init_defaults(PHONE, crate::core::permissions::PairRoute::Here);
        let all: serde_json::Map<String, Value> = crate::core::permissions::ALL_PERMISSION_KEYS.iter().map(|k| (k.to_string(), json!(true))).collect();
        store.merge(&json!({ PHONE: all }), &[PHONE.to_string()], true);
    }
    let (packets, token) = mgr.insert_test_peer(PHONE, ip).await;
    Pc { mgr, effects, packets, ip: ip.to_string(), token, _dir: dir }
}

impl Pc {
    fn switch(&self, key: &str, on: bool) {
        self.mgr.permissions().lock().unwrap().merge(&json!({ PHONE: { key: on } }), &[PHONE.to_string()], true);
    }

    async fn packet(&self, packet_type: &str, body: Value) {
        self.mgr.handle_host_packet(PHONE, &LinkPacket::new(packet_type, body)).await;
    }

    async fn line(&self, line: &str) {
        self.mgr.handle_input_line(&self.ip, &self.token, line).await;
    }

    /// What reached the effects, waiting a moment for handlers that run on their own task.
    async fn effects_after(&self, wait: Duration) -> Vec<String> {
        let deadline = tokio::time::Instant::now() + wait;
        loop {
            let seen = self.effects.0.lock().unwrap().len();
            if seen > 0 || tokio::time::Instant::now() >= deadline {
                return self.effects.take();
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }

    /// The packets sent back to the phone so far, waiting up to `wait` for the first.
    async fn replies(&mut self, wait: Duration) -> Vec<LinkPacket> {
        let mut out = Vec::new();
        if let Ok(Some(first)) = tokio::time::timeout(wait, self.packets.recv()).await {
            out.push(first);
        }
        while let Ok(more) = self.packets.try_recv() {
            out.push(more);
        }
        out
    }
}

/// One thing a feature does, and what it is seen to do while its switch is on.
enum Item {
    Packet(&'static str, Value, &'static str),
    Line(&'static str, &'static str),
}

fn feature(key: &str) -> Vec<Item> {
    use Item::*;
    match key {
        "clipboard" => vec![
            Packet("link.clipboard", json!({ "content": "hello" }), "clipboard:hello"),
            Packet("link.clipboard.connect", json!({ "content": "later", "timestamp": i64::MAX / 2 }), "clipboard:later"),
        ],
        "runcommand" => vec![Packet("link.runcommand.request", json!({ "key": "backup" }), "run:backup")],
        "remoteinput" => vec![
            Packet("link.touchpad.request", json!({ "dx": 1, "dy": 2 }), "input:move 2 4"),
            Packet("link.touchpad.request", json!({ "singleclick": true }), "input:click left"),
            Packet("link.touchpad.request", json!({ "specialKey": 12 }), "input:special 12"),
            Packet("link.digitizer", json!({ "touching": true }), "input:touch true"),
            Packet("link.digitizer.session", json!({ "action": "stop" }), "input:touch false"),
            Packet("link.remoteinput.send", json!({ "text": "hi" }), "text:hi"),
            Packet("link.remoteinput.send", json!({ "specialKey": "BACK" }), "input:key BACK"),
            Line("move 3 4", "input:move 3 4"),
            Line("click left", "input:click left"),
            Line("hold left", "input:hold left"),
            Line("scroll 0 1", "input:scroll 0 1"),
            Line("special 12", "input:special 12"),
            Line("special -65", "input:special -65"),
            Line("special 42", "input:special 42"),
            Line("special 31", "input:special 31"),
            Line("unicode 65", "input:unicode 65"),
            Line("key playpause", "input:key playpause"),
            Line("undo", "input:undo"),
            Line("dig 10 10 true", "input:setpos"),
        ],
        "remotecontrol" => vec![
            Packet("link.remotecontrol.input", json!({ "action": "tap", "x": 0.5, "y": 0.5 }), "input:abs 0.5 0.5"),
            Packet("link.remotecontrol.input", json!({ "action": "text", "text": "A" }), "input:unicode 65"),
            Packet("link.remotecontrol.input", json!({ "action": "key", "key": "ENTER" }), "input:special 12"),
            Packet("link.remotecontrol.signal", json!({ "type": "request" }), "share"),
        ],
        "location" => vec![Packet("link.location.request", json!({}), "locate")],
        "telephony" => vec![
            Packet("link.telephony", json!({ "event": "ringing", "contactName": "Ann", "phoneNumber": "1" }), "ring:true"),
            Packet("link.telephony", json!({ "event": "missedCall", "contactName": "Ann" }), "toast:Ann"),
        ],
        "notification" => vec![Packet("link.notification", json!({ "appName": "Mail", "title": "Hi", "text": "x" }), "toast:")],
        other => panic!("no dispatch test for {other}"),
    }
}

/// The switches this PC enforces through packets and input lines (fileaccess and joystick have tests
/// of their own below: their effects are a reply and a controller).
const SWITCHES: &[&str] = &["clipboard", "runcommand", "remoteinput", "remotecontrol", "location", "telephony", "notification"];

async fn run(pc: &Pc, item: &Item) {
    match item {
        Item::Packet(t, body, _) => pc.packet(t, body.clone()).await,
        Item::Line(line, _) => pc.line(line).await,
    }
}

#[tokio::test]
async fn with_a_switch_off_nothing_of_that_feature_reaches_this_pc() {
    for (n, key) in SWITCHES.iter().enumerate() {
        let mut pc = pc("dispatch-off", &format!("127.0.10.{}", n + 1)).await;
        pc.switch(key, false);
        // With remote input off a slide key still works through the presenter; everything else the
        // feature uses must do nothing.
        for item in feature(key) {
            run(&pc, &item).await;
            let seen = pc.effects_after(Duration::from_millis(50)).await;
            let what = match &item {
                Item::Packet(t, body, _) => format!("{t} {body}"),
                Item::Line(line, _) => line.to_string(),
            };
            assert!(seen.is_empty(), "{key} is off, but {what} did {seen:?}");
        }
        // A refusal goes back where the other side can show it; nothing else.
        for reply in pc.replies(Duration::from_millis(50)).await {
            match reply.packet_type.as_str() {
                "link.remotecontrol.signal" => assert_eq!(reply.body["type"], "denied"),
                "link.location" => assert_eq!(reply.body["status"], "notAllowed"),
                other => panic!("{key} is off, but {other} was sent back"),
            }
        }
    }
}

#[tokio::test]
async fn with_a_switch_on_every_one_of_its_packets_and_lines_acts() {
    for (n, key) in SWITCHES.iter().enumerate() {
        let pc = pc("dispatch-on", &format!("127.0.11.{}", n + 1)).await;
        for item in feature(key) {
            run(&pc, &item).await;
            let seen = pc.effects_after(Duration::from_secs(2)).await;
            let (what, expected) = match &item {
                Item::Packet(t, body, e) => (format!("{t} {body}"), *e),
                Item::Line(line, e) => (line.to_string(), *e),
            };
            assert!(seen.iter().any(|s| s.starts_with(expected)), "{key} is on, but {what} did {seen:?} (expected {expected})");
        }
    }
}

#[tokio::test]
async fn a_device_with_no_permission_record_gets_nothing_behind_a_switch() {
    let pc = pc("dispatch-none", "127.0.12.1").await;
    pc.mgr.forget_permissions(PHONE);
    for key in SWITCHES {
        for item in feature(key) {
            run(&pc, &item).await;
        }
    }
    assert!(pc.effects_after(Duration::from_millis(100)).await.is_empty());
}

#[tokio::test]
async fn the_joystick_switch_decides_a_paired_controllers_reports() {
    let pc = pc("dispatch-joystick", "127.0.12.3").await;
    let token = crate::core::input_relay::new_input_token();
    pc.mgr.join_test_controller(&pc.ip, &token, Some(PHONE));
    pc.switch("joystick", false);
    pc.mgr.handle_input_line(&pc.ip, &token, "js 1 2 3 4 5 6 7").await;
    assert!(pc.effects.take().is_empty(), "joystick is off");
    pc.switch("joystick", true);
    pc.mgr.handle_input_line(&pc.ip, &token, "js 1 2 3 4 5 6 7").await;
    assert_eq!(pc.effects.take(), vec!["gamepad"]);
}

/// Keys a presenter may send, and lines that are typing (or worse) and need remote input.
const SLIDE_LINES: &[&str] = &["special 4", "special 5", "special 6", "special 7", "special 8", "special 9", "special 14", "special 25"];
const TYPING_LINES: &[&str] = &[
    "special 12", "special -65", "special -13", "special 42", "special 40", "special 41", "special 43", "special 1", "special 31",
    "special 99", "unicode 65", "move 1 1", "abs 0.5 0.5", "setpos 1 1", "click left", "hold left", "touch true", "scroll 0 1",
    "key playpause", "undo", "redo", "dig 1 1 true", "special 8 extra",
];

#[tokio::test]
async fn a_presenter_can_change_slides_but_not_type() {
    let pc = pc("dispatch-presenter", "127.0.12.4").await;
    pc.switch("remoteinput", false);
    for line in SLIDE_LINES {
        pc.line(line).await;
        assert_eq!(pc.effects.take(), vec![format!("input:{line}")], "{line} is a slide key");
    }
    pc.line("pmove 0.5 -0.25").await;
    assert_eq!(pc.effects.take(), vec!["presenter_move 0.5 -0.25"]);
    // A step is a fraction of the screen: an endless or huge one is not passed on as it is.
    for line in ["pmove NaN 0", "pmove inf 0", "pmove 0"] {
        pc.line(line).await;
        assert!(pc.effects.take().is_empty(), "{line}");
    }
    pc.line("pmove 9 -9").await;
    assert_eq!(pc.effects.take(), vec!["presenter_move 1 -1"]);
    pc.line("pstop").await;
    assert_eq!(pc.effects.take(), vec!["presenter_stop"]);
    for line in TYPING_LINES {
        pc.line(line).await;
        assert!(pc.effects.take().is_empty(), "{line} needs remote input");
    }
    pc.packet("link.presenter", json!({ "stop": true })).await;
    assert_eq!(pc.effects.take(), vec!["presenter_stop"]);
}

#[tokio::test]
async fn an_unpaired_presenter_guest_can_only_change_slides() {
    let pc = pc("dispatch-guest", "127.0.12.5").await;
    let (ip, token) = ("127.0.12.6", crate::core::input_relay::new_input_token());
    pc.mgr.admit_test_input_guest(ip, "presenter", &token, None);
    for line in SLIDE_LINES {
        pc.mgr.handle_input_line(ip, &token, line).await;
        assert_eq!(pc.effects.take(), vec![format!("input:{line}")], "{line} is a slide key");
    }
    for line in TYPING_LINES {
        pc.mgr.handle_input_line(ip, &token, line).await;
        assert!(pc.effects.take().is_empty(), "a presenter guest typed {line}");
    }
}

#[tokio::test]
async fn a_paired_device_joining_as_a_guest_is_held_to_its_switches() {
    let pc = pc("dispatch-paired-guest", "127.0.12.7").await;
    let (ip, token) = ("127.0.12.8", crate::core::input_relay::new_input_token());
    pc.mgr.admit_test_input_guest(ip, "touchpad", &token, Some(PHONE));
    pc.switch("remoteinput", false);
    pc.mgr.handle_input_line(ip, &token, "move 1 1").await;
    assert!(pc.effects.take().is_empty(), "remote input is off for this device");
    pc.switch("remoteinput", true);
    pc.mgr.handle_input_line(ip, &token, "move 1 1").await;
    assert_eq!(pc.effects.take(), vec!["input:move 1 1"]);
}

#[tokio::test]
async fn a_wrong_token_from_a_paired_address_is_refused() {
    let pc = pc("dispatch-token", "127.0.12.9").await;
    pc.mgr.handle_input_line(&pc.ip, &crate::core::input_relay::new_input_token(), "move 1 1").await;
    assert!(pc.effects.take().is_empty());
}

#[tokio::test]
async fn two_tunnelled_devices_are_told_apart_by_their_token() {
    // Both reached over the internet, so both show at the tunnel's address; the token's key is who sent it.
    const OTHER: &str = "other-phone";
    let pc = pc("dispatch-two-tunnels", "127.0.0.1").await;
    let (_packets, other_token) = pc.mgr.insert_test_peer(OTHER, "127.0.0.1").await;
    pc.mgr.permissions().lock().unwrap().merge(&json!({ OTHER: { "remoteinput": true } }), &[OTHER.to_string()], true);
    pc.switch("remoteinput", false);
    pc.mgr.handle_input_line("127.0.0.1", &pc.token, "move 1 1").await;
    assert!(pc.effects.take().is_empty(), "the first phone's line is its own, and its remote input is off");
    pc.mgr.handle_input_line("127.0.0.1", &other_token, "move 1 1").await;
    assert_eq!(pc.effects.take(), vec!["input:move 1 1"], "the other phone's line is the other phone's");
}

#[test]
fn every_packet_that_acts_is_routed_with_the_permission_it_needs() {
    let expected: &[(&str, Value, Gate)] = &[
        ("link.clipboard", json!({}), Gate::Permission("clipboard")),
        ("link.clipboard.connect", json!({}), Gate::Permission("clipboard")),
        ("link.runcommand.request", json!({}), Gate::Permission("runcommand")),
        ("link.touchpad.request", json!({}), Gate::Permission("remoteinput")),
        ("link.digitizer", json!({}), Gate::Permission("remoteinput")),
        ("link.remoteinput.send", json!({}), Gate::Permission("remoteinput")),
        ("link.digitizer.session", json!({}), Gate::Permission("remoteinput")),
        ("link.remotecontrol.input", json!({}), Gate::Permission("remotecontrol")),
        ("link.remotecontrol.signal", json!({ "type": "request" }), Gate::Permission("remotecontrol")),
        ("link.remotecontrol.signal", json!({ "type": "webrtc_answer" }), Gate::Paired),
        ("link.presenter", json!({}), Gate::Permission("presenter")),
        ("link.location.request", json!({}), Gate::Permission("location")),
        ("link.telephony", json!({}), Gate::Permission("telephony")),
        ("link.notification", json!({}), Gate::Permission("notification")),
        ("link.systemvolume.request", json!({}), Gate::Permission("systemvolume")),
        ("link.mpris.request", json!({}), Gate::Permission("mpris")),
        ("link.lock.request", json!({}), Gate::Permission("lock")),
    ];
    for (packet_type, body, gate) in expected {
        let route = handlers::route(packet_type, body).unwrap_or_else(|| panic!("{packet_type} is not routed"));
        assert_eq!(route.gate, *gate, "{packet_type} {body}");
    }
    // Everything else that is routed is open to any paired device by design, and is listed here so a
    // new route cannot slip in ungated unnoticed.
    let open = [
        "link.input.token", "link.findmydevice.request", "link.rename.request", "link.rename", "link.resync.request",
        "link.audiosink.query", "link.remotemic.query", "link.capabilities", "link.remotecontrol.signal",
    ];
    for route in handlers::all_routes() {
        if route.gate == Gate::Paired {
            assert!(open.contains(&route.packet_type), "{} is open to every paired device", route.packet_type);
        }
    }
    // Packets nobody routed only ever reach the UI.
    assert!(handlers::route("link.pool.sync", &json!({})).is_none());
    assert!(handlers::route("link.made.up", &json!({})).is_none());
}

#[test]
fn the_ui_may_send_only_the_packets_it_uses() {
    use crate::commands::packets::ui_may_send;
    for allowed in [
        "link.findmydevice.request", "link.location.request", "link.lock.request", "link.flashlight", "link.dnd",
        "link.systemvolume.request", "link.mpris.request", "link.runcommand.request", "link.notification.reply",
        "link.remoteinput.send", "link.remotecontrol.signal", "link.remotecontrol.input", "link.target.display",
        "link.presenter", "link.digitizer.session", "link.walkietalkie.offer", "link.walkietalkie.rtc-ice",
    ] {
        assert!(ui_may_send(allowed), "{allowed} is sent by the UI");
    }
    for refused in [
        "link.pair", "link.identity", "link.heartbeat", "link.pool.sync", "link.pool.remove", "link.input.token",
        "link.speedtest.request", "link.share.offer", "link.capabilities", "link.clipboard", "link.fs.request",
        "link.walkietalkie.", "link.walkietalkie.a/b", "link.walkietalkie.x.y", "link.walkietalkiex", "", "anything",
    ] {
        assert!(!ui_may_send(refused), "{refused:?} must not be sendable from the web view");
    }
}

#[test]
fn turning_a_switch_on_needs_a_grant_and_turning_it_off_does_not() {
    let dir = TempDir::new("perm-merge");
    let mut store = crate::core::permissions::PermissionStore::load(dir.path());
    store.init_defaults(PHONE, crate::core::permissions::PairRoute::Here);
    let paired = [PHONE.to_string()];
    store.merge(&json!({ PHONE: { "runcommand": true, "fileaccess": true } }), &paired, true);
    // Off: applied at once, and reported as revoked.
    let revoked = store.merge(&json!({ PHONE: { "clipboard": false, "runcommand": false } }), &paired, false);
    assert_eq!(revoked.len(), 2);
    assert!(!store.check(PHONE, "clipboard"));
    // On without allow_grants: not applied.
    let update = json!({ PHONE: { "clipboard": true, "runcommand": false, "notakey": true }, "stranger": { "clipboard": true } });
    store.merge(&update, &paired, false);
    assert!(!store.check(PHONE, "clipboard"));
    // With allow_grants (the UI's switches): applied, for paired devices and known keys only.
    store.merge(&update, &paired, true);
    assert!(store.check(PHONE, "clipboard"));
    assert!(!store.check("stranger", "clipboard"));
    assert!(store.all()[PHONE].get("notakey").is_none());
    // Keys the update leaves out keep their values.
    assert!(!store.check(PHONE, "runcommand"));
    assert!(store.check(PHONE, "fileaccess"));
}

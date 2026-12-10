// Input from a paired device: the touchpad and digitizer ("remoteinput"), the presenter ("presenter")
// and taps on a streamed screen ("remotecontrol"). The same rules decide the UDP input relay's lines
// (core/input_relay.rs, line_permissions): a presenter may only change slides and move its dot;
// typing, Enter, shortcuts, clicks and pointer moves all need "remoteinput".

use std::sync::Arc;

use serde::Deserialize;
use serde_json::Value;

use super::{parse, truthy, Denied, Gate, Handler, Route};
use crate::core::rtc_share;
use crate::core::transport::DeviceManager;

pub(super) const ROUTES: &[Route] = &[
    Route { packet_type: "link.touchpad.request", gate: Gate::Permission("remoteinput"), denied: Denied::Drop, handler: Handler::Touchpad, to_ui: false },
    Route { packet_type: "link.digitizer.session", gate: Gate::Permission("remoteinput"), denied: Denied::Drop, handler: Handler::DigitizerSession, to_ui: false },
    Route { packet_type: "link.digitizer", gate: Gate::Permission("remoteinput"), denied: Denied::Drop, handler: Handler::Digitizer, to_ui: false },
    Route { packet_type: "link.remoteinput.send", gate: Gate::Permission("remoteinput"), denied: Denied::Drop, handler: Handler::RemoteInput, to_ui: false },
    Route { packet_type: "link.presenter", gate: Gate::Permission("presenter"), denied: Denied::Drop, handler: Handler::Presenter, to_ui: false },
    Route { packet_type: "link.remotecontrol.input", gate: Gate::Permission("remotecontrol"), denied: Denied::Drop, handler: Handler::RemoteControlInput, to_ui: false },
];

/// The "special" key codes a presenter may send: the arrows, Page Up and Page Down (previous and next
/// slide), Escape (end the show) and F5 (start it). Anything else, a typed character (a negative
/// code), Enter, Backspace, F11 or a Ctrl shortcut, is typing and needs "remoteinput".
pub(crate) const SLIDE_KEYS: &[i32] = &[4, 5, 6, 7, 8, 9, 14, 25];

const PRESENTER: &[&str] = &["presenter"];
const PRESENTER_OR_INPUT: &[&str] = &["presenter", "remoteinput"];
const INPUT: &[&str] = &["remoteinput"];

/// The permissions that let a UDP input line act; any one of them is enough. Every line not listed
/// here is input injection and needs "remoteinput". Controller lines ("js ...") are not here: the
/// joystick checks its own sessions (core/joystick.rs).
pub(crate) fn line_permissions(line: &str) -> &'static [&'static str] {
    let mut words = line.split_whitespace();
    match (words.next(), words.next(), words.next()) {
        (Some("pmove"), Some(_), Some(_)) | (Some("pstop"), None, None) => PRESENTER,
        (Some("special"), Some(code), None) if code.parse::<i32>().is_ok_and(|c| SLIDE_KEYS.contains(&c)) => PRESENTER_OR_INPUT,
        _ => INPUT,
    }
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct TouchpadRequest {
    #[serde(deserialize_with = "truthy")]
    scroll: bool,
    dx: Option<f64>,
    dy: Option<f64>,
    #[serde(deserialize_with = "truthy")]
    singleclick: bool,
    #[serde(deserialize_with = "truthy")]
    doubleclick: bool,
    #[serde(deserialize_with = "truthy")]
    rightclick: bool,
    #[serde(deserialize_with = "truthy")]
    middleclick: bool,
    #[serde(deserialize_with = "truthy")]
    singlehold: bool,
    #[serde(deserialize_with = "truthy")]
    singlerelease: bool,
    special_key: Option<i64>,
}

/// A touchpad request as a line of the input protocol.
fn touchpad_line(r: &TouchpadRequest) -> Option<String> {
    const SPEED: f64 = 2.0;
    if r.scroll {
        return Some(format!("scroll {} {}", r.dx.unwrap_or(0.0), -r.dy.unwrap_or(0.0)));
    }
    if let (Some(dx), Some(dy)) = (r.dx, r.dy) {
        return Some(format!("move {} {}", dx * SPEED, dy * SPEED));
    }
    let click = [
        (r.singleclick, "click left"),
        (r.doubleclick, "click double"),
        (r.rightclick, "click right"),
        (r.middleclick, "click middle"),
        (r.singlehold, "hold left"),
        (r.singlerelease, "release left"),
    ];
    match click.iter().find(|(on, _)| *on) {
        Some((_, line)) => Some(line.to_string()),
        None => r.special_key.map(|k| format!("special {}", k)),
    }
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct DigitizerSession {
    action: String,
    width: f64,
    height: f64,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct DigitizerEvent {
    active: Option<bool>,
    touching: Option<bool>,
    x: Option<f64>,
    y: Option<f64>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct PresenterBody {
    #[serde(deserialize_with = "truthy")]
    stop: bool,
}

pub(super) async fn on_touchpad(manager: &DeviceManager, device_id: &str, kind: &str, body: &Value) {
    let Some(request) = parse::<TouchpadRequest>(kind, body) else { return };
    manager.note_input_activity(device_id, "touchpad").await;
    if let Some(line) = touchpad_line(&request) {
        manager.effects().input(manager, &line);
    }
}

pub(super) async fn on_digitizer_session(manager: &DeviceManager, device_id: &str, kind: &str, body: &Value) {
    let Some(session) = parse::<DigitizerSession>(kind, body) else { return };
    if session.action == "start" {
        manager.plugin_state.lock().await.digitizer = (session.width, session.height);
    } else {
        manager.plugin_state.lock().await.digitizer = (0.0, 0.0);
        manager.effects().input(manager, "touch false");
        manager.clear_input_activity(device_id).await;
    }
}

pub(super) async fn on_digitizer(manager: &DeviceManager, device_id: &str, kind: &str, body: &Value) {
    let Some(event) = parse::<DigitizerEvent>(kind, body) else { return };
    manager.note_input_activity(device_id, "touchpad").await;
    if event.active == Some(false) {
        manager.effects().input(manager, "touch false");
        return;
    }
    let (width, height) = manager.plugin_state.lock().await.digitizer;
    if let Some(touching) = event.touching {
        manager.effects().input(manager, &format!("touch {}", touching));
    }
    if let (Some(x), Some(y), true) = (event.x, event.y, width > 0.0 && height > 0.0) {
        manager.effects().input(manager, &format!("abs {} {}", (x / width).clamp(0.0, 1.0), (y / height).clamp(0.0, 1.0)));
    }
}

/// Only the device presenting can end the presentation; the claim is released with its activity.
pub(super) async fn on_presenter(manager: &DeviceManager, device_id: &str, kind: &str, body: &Value) {
    let Some(PresenterBody { stop: true }) = parse(kind, body) else { return };
    if manager.claim_presenter(device_id, false).await {
        manager.clear_input_activity(device_id).await;
        manager.effects().presenter_stop(manager);
    }
}

pub(super) async fn on_remote_control_input(manager: &Arc<DeviceManager>, device_id: &str, body: &Value) {
    // A phone is steered only by the device it chose to share its screen with, while it does; the switch alone
    // is not enough. A PC takes input on the switch, as its remote control always has.
    if manager.platform().video.asks_before_sharing() && !manager.shares_screen_with(device_id).await {
        return;
    }
    // On the second screen, a tap lands on that monitor rather than the main one.
    let screen = manager.plugin_state.lock().await.screens.get(device_id).map(|s| s.load(std::sync::atomic::Ordering::Relaxed));
    // A phone extending this PC is not remote-controlling it, and is listed as such.
    manager.note_input_activity(device_id, if screen.is_some() { "extendscreen" } else { "remotecontrol" }).await;
    let monitor = match screen {
        Some(screen) if screen != 0 => tokio::task::spawn_blocking(move || rtc_share::second_screen(screen)).await.ok().flatten(),
        _ => None,
    };
    for line in remote_control_lines(body) {
        manager.effects().input(manager, &place_on_monitor(line, monitor));
    }
}

/// Typing from another device: its text, then a key it names ("BACK", "VOLUME_UP") or numbers (a "special" code).
pub(super) async fn on_remote_input(manager: &DeviceManager, device_id: &str, body: &Value) {
    manager.note_input_activity(device_id, "touchpad").await;
    if let Some(text) = body.get("text").and_then(|v| v.as_str()).filter(|t| !t.is_empty()) {
        manager.effects().text(manager, text);
    }
    if let Some(line) = remote_key_line(body) {
        manager.effects().input(manager, &line);
    }
}

fn remote_key_line(body: &Value) -> Option<String> {
    match body.get("specialKey").and_then(|v| v.as_str()).map(str::trim) {
        Some(code) if code.parse::<i32>().is_ok() => Some(format!("special {code}")),
        Some(name) if crate::core::input_line::key_for_name(name).is_some() => Some(format!("key {name}")),
        _ => None,
    }
}

/// Wheel notches for a finger moving the full height of the viewed screen.
const SCROLL_NOTCHES_PER_SCREEN: f64 = 6.0;

/// A viewer's remote-control input as lines of the input protocol.
pub(crate) fn remote_control_lines(body: &Value) -> Vec<String> {
    let num = |k: &str, default: f64| body.get(k).and_then(|v| v.as_f64()).unwrap_or(default);
    match body.get("action").and_then(|v| v.as_str()) {
        Some("tap") | Some("click") => vec![
            format!("abs {} {}", num("x", 0.5), num("y", 0.5)),
            format!("click {}", body.get("button").and_then(|v| v.as_str()).unwrap_or("left")),
        ],
        // The wheel scrolls whatever is under the pointer, so the pointer first goes to where the finger is.
        // Then the finger's travel becomes wheel notches (six per full screen height), with the content
        // following the finger as on a touchscreen: a finger moving up scrolls the page down.
        Some("scroll") | Some("swipe") => vec![
            format!("abs {} {}", num("startX", 0.5), num("startY", 0.5)),
            format!("scroll 0 {}", (num("endY", 0.5) - num("startY", 0.5)) * SCROLL_NOTCHES_PER_SCREEN),
        ],
        Some("text") => body
            .get("text")
            .and_then(|v| v.as_str())
            .map(|t| t.chars().map(|c| format!("unicode {}", c as u32)).collect())
            .unwrap_or_default(),
        Some("key") => match body.get("key").and_then(|v| v.as_str()) {
            Some("BACKSPACE") => vec!["special 1".into()],
            Some("ENTER") => vec!["special 12".into()],
            Some("BACK") => vec!["special 14".into()],
            _ => vec![],
        },
        _ => vec![],
    }
}

/// Moves an `abs` pointer position (0..1 across the main screen) onto the given monitor, in desktop
/// pixels. Other lines, and every line when there is no monitor, are left as they are.
pub(crate) fn place_on_monitor(line: String, monitor: Option<rtc_share::Rect>) -> String {
    let Some(m) = monitor else { return line };
    let parts: Vec<&str> = line.split_whitespace().collect();
    match parts.as_slice() {
        ["abs", x, y] => match (x.parse::<f64>(), y.parse::<f64>()) {
            (Ok(rx), Ok(ry)) => {
                let px = m.x + (rx.clamp(0.0, 1.0) * (m.width.saturating_sub(1)) as f64).round() as i32;
                let py = m.y + (ry.clamp(0.0, 1.0) * (m.height.saturating_sub(1)) as f64).round() as i32;
                format!("setpos {} {}", px, py)
            }
            _ => line,
        },
        _ => line,
    }
}

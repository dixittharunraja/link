// The input protocol's lines ("move dx dy", "click left", "special 12", ...), parsed once into events the
// platform applies (platform::Controls). A line comes from a paired device or a guest over the UDP relay, or
// from a packet handler; it was already checked against the sender's permissions. Anything malformed is
// dropped here, so no platform sees a NaN, an endless number or an unknown word.

use std::sync::Mutex;
use std::time::{Duration, Instant};

/// The longest line any sender writes is well under this; a longer one is not the protocol.
const MAX_LINE: usize = 256;
/// The largest pointer or scroll step one line may ask for.
const MAX_STEP: f64 = 10_000.0;
/// The largest screen coordinate a "setpos" may name.
const MAX_POSITION: f64 = 100_000.0;
/// The most characters one typing packet applies; a longer paste is cut here.
pub const MAX_TEXT: usize = 4096;

#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum Button {
    Left,
    Right,
    Middle,
    /// Two left clicks.
    Double,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum Key {
    Backspace,
    Delete,
    Tab,
    Left,
    Up,
    Right,
    Down,
    PageUp,
    PageDown,
    Enter,
    Escape,
    /// Starts a slide show (F5 on a PC).
    StartShow,
    Fullscreen,
    SelectAll,
    Copy,
    Paste,
    Cut,
    Back,
    Home,
    Recents,
    Lock,
    VolumeUp,
    VolumeDown,
    Menu,
    PlayPause,
    MediaNext,
    MediaPrev,
    MediaStop,
}

#[derive(Debug, Clone, PartialEq, uniffi::Enum)]
pub enum InputEvent {
    /// Moves the pointer by this much.
    Move { dx: f64, dy: f64 },
    /// Puts the pointer at a fraction of the screen (0..1 each way).
    Abs { x: f64, y: f64 },
    /// Puts the pointer at this pixel.
    SetPos { x: f64, y: f64 },
    /// A pen or finger touching (true) or lifted (false) where the pointer is.
    Touch { down: bool },
    Click { button: Button },
    /// The left button held down (true) or let go.
    Hold { down: bool },
    /// Scrolls; `dy` in wheel notches.
    Scroll { dx: f64, dy: f64 },
    Key { key: Key },
    Text { text: String },
    Undo,
    Redo,
}

/// The event a line stands for; None when the line is not one of the protocol's.
pub fn parse(line: &str) -> Option<InputEvent> {
    if line.len() > MAX_LINE {
        return None;
    }
    let words: Vec<&str> = line.split_whitespace().take(4).collect();
    let num = |i: usize| words.get(i).and_then(|w| w.parse::<f64>().ok()).filter(|v| v.is_finite());
    let step = |i: usize| num(i).map(|v| v.clamp(-MAX_STEP, MAX_STEP));
    Some(match words.as_slice() {
        ["move", ..] => InputEvent::Move { dx: step(1)?, dy: step(2)? },
        ["abs", ..] => InputEvent::Abs { x: num(1)?.clamp(0.0, 1.0), y: num(2)?.clamp(0.0, 1.0) },
        ["setpos", ..] => InputEvent::SetPos { x: num(1)?.clamp(0.0, MAX_POSITION), y: num(2)?.clamp(0.0, MAX_POSITION) },
        ["touch", state] => InputEvent::Touch { down: *state == "true" },
        ["click", button] => InputEvent::Click {
            button: match *button {
                "left" => Button::Left,
                "right" => Button::Right,
                "middle" => Button::Middle,
                "double" => Button::Double,
                _ => return None,
            },
        },
        ["hold", "left"] => InputEvent::Hold { down: true },
        ["release", "left"] => InputEvent::Hold { down: false },
        ["scroll", ..] => InputEvent::Scroll { dx: step(1)?, dy: step(2)? },
        ["key", name] => InputEvent::Key { key: key_for_name(name)? },
        ["unicode", code] => text_for(code.parse::<u32>().ok()?)?,
        ["special", code] => key_for_code(code.parse::<i32>().ok()?)?,
        ["undo"] => InputEvent::Undo,
        ["redo"] => InputEvent::Redo,
        _ => return None,
    })
}

/// Typed text as one event (inserted at once, not a character at a time); control characters are dropped.
pub fn text_event(text: &str) -> Option<InputEvent> {
    let text: String = text.chars().filter(|c| !c.is_control()).take(MAX_TEXT).collect();
    (!text.is_empty()).then_some(InputEvent::Text { text })
}

/// One axis of a presenter step ("pmove dx dy"), a fraction of the screen: None when it is not a number.
pub fn presenter_step(word: &str) -> Option<f64> {
    word.parse::<f64>().ok().filter(|v| v.is_finite()).map(|v| v.clamp(-1.0, 1.0))
}

fn text_for(code: u32) -> Option<InputEvent> {
    char::from_u32(code).filter(|c| !c.is_control()).map(|c| InputEvent::Text { text: c.to_string() })
}

/// A "special N" code: the keys a touchpad or presenter sends by number; a negative code is a character.
pub fn key_for_code(code: i32) -> Option<InputEvent> {
    if code < 0 {
        return text_for(code.unsigned_abs());
    }
    let key = match code {
        1 => Key::Backspace,
        4 => Key::Left,
        5 => Key::Up,
        6 => Key::Right,
        7 => Key::Down,
        8 => Key::PageUp,
        9 => Key::PageDown,
        12 => Key::Enter,
        14 => Key::Escape,
        25 => Key::StartShow,
        31 => Key::Fullscreen,
        40 => Key::SelectAll,
        41 => Key::Copy,
        42 => Key::Paste,
        43 => Key::Cut,
        _ => return None,
    };
    Some(InputEvent::Key { key })
}

/// A key by name, as a "key" line or a remote-input packet's `specialKey` gives it (any case).
#[uniffi::export]
pub fn key_for_name(name: &str) -> Option<Key> {
    Some(match name.to_ascii_uppercase().as_str() {
        "BACKSPACE" => Key::Backspace,
        "DELETE" => Key::Delete,
        "TAB" => Key::Tab,
        "LEFT" | "DPAD_LEFT" => Key::Left,
        "UP" | "DPAD_UP" => Key::Up,
        "RIGHT" | "DPAD_RIGHT" => Key::Right,
        "DOWN" | "DPAD_DOWN" => Key::Down,
        "PAGE_UP" => Key::PageUp,
        "PAGE_DOWN" => Key::PageDown,
        "ENTER" | "CENTER" | "DPAD_CENTER" => Key::Enter,
        "ESCAPE" => Key::Escape,
        "FULLSCREEN" => Key::Fullscreen,
        "SELECT_ALL" => Key::SelectAll,
        "COPY" => Key::Copy,
        "PASTE" => Key::Paste,
        "CUT" => Key::Cut,
        "BACK" => Key::Back,
        "HOME" => Key::Home,
        "RECENTS" => Key::Recents,
        "LOCK" | "POWER" | "SLEEP" => Key::Lock,
        "VOLUME_UP" => Key::VolumeUp,
        "VOLUME_DOWN" => Key::VolumeDown,
        "MENU" => Key::Menu,
        "PLAYPAUSE" | "PLAY_PAUSE" | "MEDIA_PLAY_PAUSE" => Key::PlayPause,
        "NEXT" => Key::MediaNext,
        "PREV" => Key::MediaPrev,
        "STOP" => Key::MediaStop,
        _ => return None,
    })
}

/// A sender over UDP repeats "hold left" and "release left" so a lost datagram cannot leave the button stuck;
/// a repeat soon after the first is dropped, so the button is not pressed or released twice.
#[derive(Default)]
pub struct HoldFilter(Mutex<Option<(bool, Instant)>>);

const REPEAT_WINDOW: Duration = Duration::from_millis(500);

impl HoldFilter {
    /// Whether this event should be applied (every event but a repeated hold or release).
    pub fn admits(&self, event: &InputEvent) -> bool {
        let InputEvent::Hold { down } = *event else { return true };
        let Ok(mut last) = self.0.lock() else { return true };
        if last.is_some_and(|(was_down, at)| was_down == down && at.elapsed() < REPEAT_WINDOW) {
            return false;
        }
        *last = Some((down, Instant::now()));
        true
    }
}

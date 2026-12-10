// Mouse and keyboard injection on Windows: the events the input protocol's lines stand for
// (core/input_line.rs), applied with SendInput. The desktop's platform::Controls calls it.

use std::sync::Mutex;

use crate::core::input_line::{Button, InputEvent, Key};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::*;
use windows_sys::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SetCursorPos, SM_CXSCREEN, SM_CYSCREEN};

// Fractional motion that rounding dropped, carried into the next event so slow drags aren't lost.
#[derive(Default)]
struct Carry {
    x: f64,
    y: f64,
    scroll: f64,
}
static CARRY: Mutex<Carry> = Mutex::new(Carry { x: 0.0, y: 0.0, scroll: 0.0 });

fn send(inputs: &[INPUT]) {
    // SAFETY: the pointer and count describe the slice exactly, and cbSize is the size of the INPUT the slice holds; SendInput only reads them.
    unsafe {
        SendInput(inputs.len() as u32, inputs.as_ptr(), std::mem::size_of::<INPUT>() as i32);
    }
}

fn mouse(flags: u32, dx: i32, dy: i32, data: i32) -> INPUT {
    // SAFETY: INPUT is a plain C struct (a tag and a union of plain structs), for which all-zero bytes are valid.
    let mut input: INPUT = unsafe { std::mem::zeroed() };
    input.r#type = INPUT_MOUSE;
    input.Anonymous.mi = MOUSEINPUT { dx, dy, mouseData: data as u32, dwFlags: flags, time: 0, dwExtraInfo: 0 };
    input
}

fn key(vk: u16, scan: u16, flags: u32) -> INPUT {
    // SAFETY: INPUT is a plain C struct (a tag and a union of plain structs), for which all-zero bytes are valid.
    let mut input: INPUT = unsafe { std::mem::zeroed() };
    input.r#type = INPUT_KEYBOARD;
    input.Anonymous.ki = KEYBDINPUT { wVk: vk, wScan: scan, dwFlags: flags, time: 0, dwExtraInfo: 0 };
    input
}

fn tap(vk: u16) {
    send(&[key(vk, 0, 0), key(vk, 0, KEYEVENTF_KEYUP)]);
}

fn chord(modifier: u16, vk: u16) {
    send(&[key(modifier, 0, 0), key(vk, 0, 0), key(vk, 0, KEYEVENTF_KEYUP), key(modifier, 0, KEYEVENTF_KEYUP)]);
}

fn unicode(code: u16) {
    send(&[key(0, code, KEYEVENTF_UNICODE), key(0, code, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP)]);
}

fn click(down: u32, up: u32) {
    send(&[mouse(down | up, 0, 0, 0)]);
}

fn key_tap(key: Key) {
    let vk = match key {
        Key::SelectAll => return chord(VK_CONTROL, b'A' as u16),
        Key::Copy => return chord(VK_CONTROL, b'C' as u16),
        Key::Paste => return chord(VK_CONTROL, b'V' as u16),
        Key::Cut => return chord(VK_CONTROL, b'X' as u16),
        Key::Backspace => VK_BACK,
        Key::Delete => VK_DELETE,
        Key::Tab => VK_TAB,
        Key::Left => VK_LEFT,
        Key::Up => VK_UP,
        Key::Right => VK_RIGHT,
        Key::Down => VK_DOWN,
        Key::PageUp => VK_PRIOR,
        Key::PageDown => VK_NEXT,
        Key::Enter => VK_RETURN,
        Key::Escape | Key::Back => VK_ESCAPE,
        Key::StartShow => VK_F5,
        Key::Fullscreen => VK_F11,
        Key::VolumeUp => VK_VOLUME_UP,
        Key::VolumeDown => VK_VOLUME_DOWN,
        Key::PlayPause => VK_MEDIA_PLAY_PAUSE,
        Key::MediaNext => VK_MEDIA_NEXT_TRACK,
        Key::MediaPrev => VK_MEDIA_PREV_TRACK,
        Key::MediaStop => VK_MEDIA_STOP,
        Key::Menu => VK_APPS,
        // Locking and the task view are the PC's own business (handled as packets, not keys).
        Key::Home | Key::Recents | Key::Lock => return,
    };
    tap(vk);
}

pub fn screen_size() -> (f64, f64) {
    // SAFETY: GetSystemMetrics takes an index and touches no memory of ours.
    unsafe { (GetSystemMetrics(SM_CXSCREEN) as f64, GetSystemMetrics(SM_CYSCREEN) as f64) }
}

pub fn apply(event: InputEvent) {
    match event {
        InputEvent::Move { dx, dy } => {
            let Ok(mut carry) = CARRY.lock() else { return };
            let (raw_x, raw_y) = (dx + carry.x, dy + carry.y);
            let (ix, iy) = (raw_x.round() as i32, raw_y.round() as i32);
            carry.x = raw_x - ix as f64;
            carry.y = raw_y - iy as f64;
            if ix != 0 || iy != 0 {
                send(&[mouse(MOUSEEVENTF_MOVE, ix, iy, 0)]);
            }
        }
        InputEvent::Abs { x, y } => send(&[mouse(MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE, (x * 65535.0) as i32, (y * 65535.0) as i32, 0)]),
        // SAFETY: SetCursorPos takes two integers and touches no memory of ours.
        InputEvent::SetPos { x, y } => unsafe {
            SetCursorPos(x as i32, y as i32);
        },
        InputEvent::Touch { down } | InputEvent::Hold { down } => {
            send(&[mouse(if down { MOUSEEVENTF_LEFTDOWN } else { MOUSEEVENTF_LEFTUP }, 0, 0, 0)]);
        }
        InputEvent::Click { button } => match button {
            Button::Left => click(MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP),
            Button::Right => click(MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP),
            Button::Middle => click(MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP),
            Button::Double => {
                click(MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP);
                click(MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP);
            }
        },
        InputEvent::Scroll { dy, .. } => {
            let Ok(mut carry) = CARRY.lock() else { return };
            let raw = dy * 120.0 + carry.scroll;
            let notches = raw.round() as i32;
            carry.scroll = raw - notches as f64;
            if notches != 0 {
                send(&[mouse(MOUSEEVENTF_WHEEL, 0, 0, notches)]);
            }
        }
        InputEvent::Key { key } => key_tap(key),
        InputEvent::Text { text } => {
            for unit in text.encode_utf16() {
                unicode(unit);
            }
        }
        InputEvent::Undo => chord(VK_CONTROL, b'Z' as u16),
        InputEvent::Redo => chord(VK_CONTROL, b'Y' as u16),
    }
}

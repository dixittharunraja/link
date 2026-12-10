// The input protocol's lines, parsed once for every platform (core/input_line.rs).

use crate::core::input_line::{key_for_name, parse, Button, HoldFilter, InputEvent, Key};

#[test]
fn parses_every_line_of_the_protocol() {
    let cases = [
        ("move 3 -4.5", InputEvent::Move { dx: 3.0, dy: -4.5 }),
        ("abs 0.25 0.75", InputEvent::Abs { x: 0.25, y: 0.75 }),
        ("setpos 100 200", InputEvent::SetPos { x: 100.0, y: 200.0 }),
        ("touch true", InputEvent::Touch { down: true }),
        ("touch false", InputEvent::Touch { down: false }),
        ("click left", InputEvent::Click { button: Button::Left }),
        ("click right", InputEvent::Click { button: Button::Right }),
        ("click middle", InputEvent::Click { button: Button::Middle }),
        ("click double", InputEvent::Click { button: Button::Double }),
        ("hold left", InputEvent::Hold { down: true }),
        ("release left", InputEvent::Hold { down: false }),
        ("scroll 0 -1.5", InputEvent::Scroll { dx: 0.0, dy: -1.5 }),
        ("key playpause", InputEvent::Key { key: Key::PlayPause }),
        ("unicode 233", InputEvent::Text { text: "é".into() }),
        ("special 12", InputEvent::Key { key: Key::Enter }),
        ("special -65", InputEvent::Text { text: "A".into() }),
        ("undo", InputEvent::Undo),
        ("redo", InputEvent::Redo),
    ];
    for (line, event) in cases {
        assert_eq!(parse(line), Some(event), "{line}");
    }
}

#[test]
fn hostile_lines_are_ignored_or_clamped() {
    for line in ["", "bogus 1", "move NaN 1", "move 1e309 0", "move 1", "click sideways", "unicode 7", "special 99", "hold right", &"move 1 1 ".repeat(2000)] {
        assert_eq!(parse(line), None, "{line:.40}");
    }
    assert_eq!(parse("move 1e300 -1e300"), Some(InputEvent::Move { dx: 10_000.0, dy: -10_000.0 }));
    assert_eq!(parse("abs 2 -1"), Some(InputEvent::Abs { x: 1.0, y: 0.0 }));
    assert_eq!(parse("setpos -5 1e12"), Some(InputEvent::SetPos { x: 0.0, y: 100_000.0 }));
    assert_eq!(parse("touch yes"), Some(InputEvent::Touch { down: false }));
}

#[test]
fn special_codes_keep_the_desktop_meanings() {
    assert_eq!(parse("special 25"), Some(InputEvent::Key { key: Key::StartShow }));
    assert_eq!(parse("special 31"), Some(InputEvent::Key { key: Key::Fullscreen }));
    assert_eq!(parse("special 4"), Some(InputEvent::Key { key: Key::Left }));
    assert_eq!(parse("special 41"), Some(InputEvent::Key { key: Key::Copy }));
}

#[test]
fn key_names_from_a_phone_map_to_keys() {
    assert_eq!(key_for_name("BACK"), Some(Key::Back));
    assert_eq!(key_for_name("POWER"), Some(Key::Lock));
    assert_eq!(key_for_name("page_down"), Some(Key::PageDown));
    assert_eq!(key_for_name("VOLUME_UP"), Some(Key::VolumeUp));
    assert_eq!(key_for_name("SELF_DESTRUCT"), None);
}

#[test]
fn every_key_the_tv_remote_sends_maps() {
    for name in [
        "BACK", "COPY", "CUT", "DELETE", "DPAD_CENTER", "DPAD_DOWN", "DPAD_LEFT", "DPAD_RIGHT", "DPAD_UP", "ENTER", "HOME", "MENU",
        "PASTE", "PLAY_PAUSE", "MEDIA_PLAY_PAUSE", "SELECT_ALL", "TAB", "VOLUME_DOWN", "VOLUME_UP",
    ] {
        assert!(key_for_name(name).is_some(), "{name}");
    }
    assert_eq!(key_for_name("DPAD_UP"), Some(Key::Up));
    assert_eq!(key_for_name("DPAD_CENTER"), Some(Key::Enter));
}

#[test]
fn a_repeated_hold_within_half_a_second_is_dropped() {
    let filter = HoldFilter::default();
    let (hold, release) = (InputEvent::Hold { down: true }, InputEvent::Hold { down: false });
    assert!(filter.admits(&hold));
    assert!(!filter.admits(&hold), "the repeat");
    assert!(filter.admits(&InputEvent::Move { dx: 1.0, dy: 0.0 }), "other events pass");
    assert!(filter.admits(&release));
    assert!(!filter.admits(&release), "the repeat");
    assert!(filter.admits(&hold), "a new press");
}

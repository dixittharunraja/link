// The sealed UDP input datagrams (core/input_crypto.rs). The Android app seals and opens the same
// format, so the fixed vectors below were computed independently of this code (Node's crypto: HKDF-SHA256
// and ChaCha20-Poly1305) and are repeated in the wire spec the Java side is built from.

use crate::core::input_crypto::{key_id_of, InputKey, ReplayWindow, HEADER_LEN, REPLAY_WINDOW};

const TOKEN: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

#[test]
fn matches_independently_computed_vectors() {
    let key = InputKey::derive(TOKEN);
    assert_eq!(hex::encode(key.id), "66a88562cec3269b");
    assert_eq!(hex::encode(key.seal(1, "move 3 -2")), "0166a88562cec3269b0000000000000001f84f52c3d7f215d420b4e40275b91ae4c820e17976e3c627ab");
    assert_eq!(hex::encode(key.seal(2, "click left")), "0166a88562cec3269b0000000000000002fb77f4246ccb1f8c7dfc176fdab657dc63e993a603f8c8abf924");
    assert_eq!(
        hex::encode(key.seal(0x0102030405060708, "js 0 0 0 0 0 0 0")),
        "0166a88562cec3269b01020304050607084bedbbe69dd2c0e2f64b49c2abb881fa71ed75f24f7392694610604a4d119086"
    );
}

#[test]
fn a_sealed_line_opens_with_its_counter() {
    let key = InputKey::derive(TOKEN);
    let datagram = key.seal(7, "scroll 0 -3");
    assert_eq!(key_id_of(&datagram), Some(key.id));
    assert_eq!(key.open(&datagram), Some((7, "scroll 0 -3".to_string())));
}

#[test]
fn the_token_never_appears_in_a_datagram() {
    let datagram = InputKey::derive(TOKEN).seal(1, "move 1 1");
    let text = String::from_utf8_lossy(&datagram);
    assert!(!text.contains(TOKEN) && !text.contains("move"), "token or command visible on the wire");
}

#[test]
fn any_changed_byte_is_refused() {
    let key = InputKey::derive(TOKEN);
    let datagram = key.seal(3, "click left");
    for i in 0..datagram.len() {
        let mut tampered = datagram.clone();
        tampered[i] ^= 0x01;
        assert_eq!(key.open(&tampered), None, "a flipped bit at byte {i} was accepted");
    }
    assert_eq!(key.open(&datagram[..datagram.len() - 1]), None, "a truncated datagram was accepted");
}

#[test]
fn another_sessions_key_cannot_open_it() {
    let datagram = InputKey::derive(TOKEN).seal(1, "click left");
    let other = InputKey::derive("ffeeddccbbaa99887766554433221100ffeeddccbbaa99887766554433221100");
    assert_ne!(other.id, InputKey::derive(TOKEN).id);
    assert_eq!(other.open(&datagram), None);
    // Same key id forced into the header: the tag still fails.
    let mut forged = datagram.clone();
    forged[1..9].copy_from_slice(&other.id);
    assert_eq!(other.open(&forged), None);
}

#[test]
fn the_old_plaintext_form_and_counter_zero_are_refused() {
    let key = InputKey::derive(TOKEN);
    let plaintext = format!("{} move 1 1", TOKEN);
    assert_eq!(key_id_of(plaintext.as_bytes()), None);
    assert_eq!(key.open(plaintext.as_bytes()), None);
    assert_eq!(key.open(&key.seal(0, "move 1 1")), None, "counter 0 is never valid");
    assert_eq!(key.open(&[0x01; HEADER_LEN]), None);
}

#[test]
fn each_counter_is_taken_once() {
    let mut window = ReplayWindow::default();
    assert!(window.accept(1));
    assert!(!window.accept(1), "a replay was taken");
    assert!(window.accept(2));
    assert!(!window.accept(0));
}

#[test]
fn late_datagrams_inside_the_window_are_taken_once_and_older_ones_never() {
    let mut window = ReplayWindow::default();
    assert!(window.accept(100));
    // Reordered: 98 and 99 arrive after 100.
    assert!(window.accept(99));
    assert!(window.accept(98));
    assert!(!window.accept(99), "a reordered datagram was taken twice");
    assert!(window.accept(100 - (REPLAY_WINDOW - 1)), "the oldest counter inside the window");
    assert!(!window.accept(100 - REPLAY_WINDOW), "a counter older than the window");
    // A jump forward past the window forgets the old bits but still refuses everything behind it.
    assert!(window.accept(1000));
    assert!(!window.accept(100));
    assert!(!window.accept(1000));
}

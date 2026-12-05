use crate::core::guest::{format_guest_code, query_token, GuestHub, GUEST_CODE_LABEL};
use crate::core::pairing_window::Admission;

#[test]
fn the_token_is_read_from_the_address_dialled() {
    assert_eq!(query_token(Some("t=abc123")).as_deref(), Some("abc123"));
    assert_eq!(query_token(Some("x=1&t=abc123&y=2")).as_deref(), Some("abc123"));
    assert_eq!(query_token(Some("t=")), None);
    assert_eq!(query_token(Some("other=1")), None);
    assert_eq!(query_token(None), None);
}

#[test]
fn every_guest_that_scans_the_code_on_screen_is_a_qr_guest() {
    let hub = GuestHub::default();
    let token = hub.open_qr(1748);
    assert_eq!(hub.admit(1748, Some(&token)), Admission::Qr);
    assert_eq!(hub.admit(1748, Some(&token)), Admission::Qr, "a second phone scanning the same code joins too");
}

#[test]
fn a_code_scanned_just_before_it_redrew_still_works() {
    let hub = GuestHub::default();
    let old = hub.open_qr(1748);
    let new = hub.refresh_qr(1748).expect("the code is on screen");
    assert_eq!(hub.admit(1748, Some(&old)), Admission::Qr, "the guest was already dialling");
    assert_eq!(hub.admit(1748, Some(&new)), Admission::Qr);
    hub.refresh_qr(1748);
    assert_eq!(hub.admit(1748, Some(&old)), Admission::BadToken, "only the code just before the redraw is kept");
}

#[test]
fn a_guest_without_a_token_goes_through_the_pin() {
    let hub = GuestHub::default();
    assert_eq!(hub.admit(1748, None), Admission::Manual, "typing the address still works");
}

#[test]
fn a_token_is_only_good_for_the_tool_that_issued_it() {
    let hub = GuestHub::default();
    let joystick = hub.open_qr(1748);
    hub.open_qr(1749);
    assert_eq!(hub.admit(1749, Some(&joystick)), Admission::BadToken);
}

#[test]
fn a_token_needs_the_code_to_be_on_screen() {
    let hub = GuestHub::default();
    assert_eq!(hub.admit(1748, Some("anything")), Admission::Closed, "nothing was ever shown");
    let token = hub.open_qr(1748);
    hub.close_qr(1748);
    assert_eq!(hub.admit(1748, Some(&token)), Admission::Closed);
}

#[test]
fn a_scanned_code_is_used_once_for_each_address_it_names() {
    let hub = GuestHub::default();
    hub.remember_scan("192.168.1.5, 10.0.0.2", "AB12", "tok");
    let scan = hub.take_scan("192.168.1.5").expect("remembered");
    assert_eq!((scan.fingerprint.as_str(), scan.token.as_str()), ("ab12", "tok"));
    assert!(hub.take_scan("192.168.1.5").is_none(), "used up");
    assert!(hub.take_scan("10.0.0.2").is_some(), "the other address still has it");
    assert!(hub.take_scan("172.16.0.9").is_none());
}

// Shared vector: LinkGuestCodeTest.java asserts the same exported bytes give the same code, and the same label,
// so the two apps cannot drift apart.
#[test]
fn the_guest_code_is_the_first_four_exported_bytes_in_uppercase_hex() {
    let exported = [0xa7, 0x3c, 0x09, 0xf1, 0x5e, 0x00, 0xff, 0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc, 0xde, 0xf0, 0x01];
    assert_eq!(format_guest_code(&exported), "A73C09F1");
    assert_eq!(GUEST_CODE_LABEL, b"EXPORTER-link-guest-code-v1");
}

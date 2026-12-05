// Pairing: the freshness and replay rules for pair requests, and the v2 code both screens show, with fixed
// vectors the phone (LinkPairingProtocol) checks too.

// ---- Freshness of the pair request's timestamp (the code's salt) ----

use crate::core::pairing::{compute_verification_code_v2, pair_commitment, timestamp_is_fresh, PairReplayGuard, PAIR_TIMESTAMP_WINDOW_SECS};

const NOW: i64 = 1_700_000_000;

#[test]
fn a_timestamp_within_two_minutes_either_way_is_fresh() {
    assert_eq!(PAIR_TIMESTAMP_WINDOW_SECS, 120);
    for ts in [NOW, NOW - 120, NOW + 120, NOW - 1, NOW + 60] {
        assert!(timestamp_is_fresh(ts, NOW), "{ts} should be fresh");
    }
}

#[test]
fn an_old_future_or_absurd_timestamp_is_refused() {
    // Milliseconds where seconds are expected, an old request, one from the future, and overflow bait.
    for ts in [NOW - 121, NOW + 121, NOW * 1000, 0, -1, i64::MIN, i64::MAX] {
        assert!(!timestamp_is_fresh(ts, NOW), "{ts} should be refused");
    }
}

#[test]
fn a_timestamp_cannot_be_offered_again_by_another_certificate() {
    let mut guard = PairReplayGuard::default();
    assert!(guard.admit("fp-a", NOW, NOW));
    assert!(guard.admit("fp-a", NOW, NOW + 5), "the same device resending its pending request");
    assert!(!guard.admit("fp-b", NOW, NOW + 5), "another key reusing the timestamp");
    assert!(guard.admit("fp-b", NOW + 1, NOW + 5));
    assert!(!guard.admit("fp-c", NOW - 500, NOW), "stale requests are refused before they are recorded");
}

#[test]
fn the_guard_forgets_timestamps_that_can_no_longer_be_fresh() {
    let mut guard = PairReplayGuard::default();
    assert!(guard.admit("fp-a", NOW, NOW));
    // Long after, NOW is outside the window anyway: refused for being old, not remembered forever.
    assert!(!guard.admit("fp-b", NOW, NOW + 1000));
    assert!(guard.admit("fp-b", NOW + 1000, NOW + 1000));
}

// ---- Pairing code v2 (vectors from Node's crypto, see the wire spec) ----

#[test]
fn v2_matches_independently_computed_vectors() {
    let (requester, responder) = ([0x11u8; 32], [0x22u8; 32]);
    assert_eq!(pair_commitment(&requester), "4a27e6a4022f7cdfe946bce92182d36cd2f0226d713c5f12fb9ddf07ebfb71e5");
    let code = compute_verification_code_v2(&[0x30, 0x82, 0x01], &[0x30, 0x7f, 0xff], 1_700_000_000, &requester, &responder);
    assert_eq!(code, "8B3F751D");
    // Order of the keys does not matter; the order of the nonces does.
    assert_eq!(compute_verification_code_v2(&[0x30, 0x7f, 0xff], &[0x30, 0x82, 0x01], 1_700_000_000, &requester, &responder), code);
    assert_ne!(compute_verification_code_v2(&[0x30, 0x82, 0x01], &[0x30, 0x7f, 0xff], 1_700_000_000, &responder, &requester), code);
}

// ---- Pairing v2 state machine (OutgoingPair on the requester, IncomingPair on the responder) ----

use crate::core::pairing::{IncomingPair, OutgoingPair, PairError, PAIR_NONCE_TIMEOUT, PAIR_REVEAL_TIMEOUT};
use serde_json::json;
use std::time::{Duration, Instant};

const KEY_R: &[u8] = &[0x30, 0x82, 0x01];
const KEY_S: &[u8] = &[0x30, 0x7f, 0xff];

/// Runs steps 1-3 between a requester and a responder and returns both codes.
fn run_exchange(now: Instant) -> (OutgoingPair, IncomingPair, String, String) {
    let mut req = OutgoingPair::new(NOW, [0x11; 32], None, now);
    let mut resp = IncomingPair::from_request(&req.request_body(), NOW, [0x22; 32], false, now).expect("a v2 request");
    let code_r = req.on_nonce(&resp.nonce_body(), KEY_R, KEY_S, now).expect("the nonce");
    let code_s = resp.on_reveal(&req.reveal_body().expect("revealed"), KEY_S, KEY_R, now).expect("the reveal");
    (req, resp, code_r, code_s)
}

#[test]
fn v2_both_sides_show_the_vector_code() {
    let (req, resp, code_r, code_s) = run_exchange(Instant::now());
    assert_eq!(code_r, "8B3F751D");
    assert_eq!(code_s, "8B3F751D");
    assert!(req.is_revealed() && resp.is_revealed());
}

#[test]
fn v2_request_carries_the_version_and_the_commitment_not_the_nonce() {
    let req = OutgoingPair::new(NOW, [0x11; 32], Some("qr-token".into()), Instant::now());
    let body = req.request_body();
    assert_eq!(body["pair"], json!(true));
    assert_eq!(body["timestamp"], json!(NOW));
    assert_eq!(body["v"], json!(2));
    assert_eq!(body["commit"], json!("4a27e6a4022f7cdfe946bce92182d36cd2f0226d713c5f12fb9ddf07ebfb71e5"));
    assert_eq!(body["token"], json!("qr-token"));
    assert!(!body.to_string().contains(&"11".repeat(32)), "the nonce must not leave before the responder's is in");
    assert!(req.reveal_body().is_none(), "no reveal before the nonce");
}

#[test]
fn v2_a_request_without_the_version_is_refused_as_a_version_mismatch() {
    let now = Instant::now();
    let commit = pair_commitment(&[0x11; 32]);
    let old = json!({ "pair": true, "timestamp": NOW });
    assert_eq!(IncomingPair::from_request(&old, NOW, [0x22; 32], false, now).err(), Some(PairError::VersionMismatch));
    let stripped = json!({ "pair": true, "timestamp": NOW, "commit": commit });
    assert_eq!(IncomingPair::from_request(&stripped, NOW, [0x22; 32], false, now).err(), Some(PairError::VersionMismatch));
    let future = json!({ "pair": true, "timestamp": NOW, "v": 3, "commit": commit });
    assert_eq!(IncomingPair::from_request(&future, NOW, [0x22; 32], false, now).err(), Some(PairError::VersionMismatch));
    let text = json!({ "pair": true, "timestamp": NOW, "v": "2", "commit": commit });
    assert!(!IncomingPair::speaks_v2(&text), "the version is a number");
}

#[test]
fn v2_a_malformed_commitment_is_refused() {
    let now = Instant::now();
    for commit in [json!(null), json!(""), json!("abc"), json!("zz".repeat(32)), json!("00".repeat(33)), json!(42)] {
        let body = json!({ "pair": true, "timestamp": NOW, "v": 2, "commit": commit });
        assert_eq!(IncomingPair::from_request(&body, NOW, [0x22; 32], false, now).err(), Some(PairError::Malformed), "{commit}");
    }
}

#[test]
fn v2_a_wrong_reveal_is_refused_and_shows_no_code() {
    let now = Instant::now();
    let req = OutgoingPair::new(NOW, [0x11; 32], None, now);
    let mut resp = IncomingPair::from_request(&req.request_body(), NOW, [0x22; 32], false, now).unwrap();
    // A device in the middle that saw N_s and now tries a nonce of its own choosing.
    let wrong = json!({ "pairReveal": "33".repeat(32) });
    assert_eq!(resp.on_reveal(&wrong, KEY_S, KEY_R, now), Err(PairError::WrongReveal));
    assert!(!resp.is_revealed(), "nothing to accept after a wrong reveal");
    assert_eq!(resp.on_reveal(&json!({ "pairReveal": "11" }), KEY_S, KEY_R, now), Err(PairError::Malformed));
    assert_eq!(resp.on_reveal(&json!({}), KEY_S, KEY_R, now), Err(PairError::Malformed));
}

#[test]
fn v2_a_replayed_nonce_or_reveal_changes_nothing() {
    let now = Instant::now();
    let (mut req, mut resp, code_r, _) = run_exchange(now);
    // A second nonce (from a device in the middle, or a resend) cannot change the code on screen.
    assert_eq!(req.on_nonce(&json!({ "pairNonce": "44".repeat(32) }), KEY_R, KEY_S, now), Err(PairError::OutOfOrder));
    assert_eq!(req.reveal_body().unwrap()["pairReveal"], json!("11".repeat(32)), "still the first exchange");
    assert_eq!(code_r, "8B3F751D");
    // A second reveal is ignored too, whether right or wrong.
    assert_eq!(resp.on_reveal(&json!({ "pairReveal": "11".repeat(32) }), KEY_S, KEY_R, now), Err(PairError::OutOfOrder));
    assert_eq!(resp.on_reveal(&json!({ "pairReveal": "55".repeat(32) }), KEY_S, KEY_R, now), Err(PairError::OutOfOrder));
    assert!(resp.is_revealed());
}

#[test]
fn v2_a_resent_request_is_recognised_and_a_different_one_is_not() {
    let now = Instant::now();
    let req = OutgoingPair::new(NOW, [0x11; 32], None, now);
    let resp = IncomingPair::from_request(&req.request_body(), NOW, [0x22; 32], false, now).unwrap();
    assert!(resp.is_same_request(&req.request_body(), NOW));
    assert!(!resp.is_same_request(&req.request_body(), NOW + 1), "another timestamp");
    let other = OutgoingPair::new(NOW, [0x66; 32], None, now);
    assert!(!resp.is_same_request(&other.request_body(), NOW), "another commitment");
}

#[test]
fn v2_out_of_order_steps_are_refused() {
    let now = Instant::now();
    // A nonce that is not 32 bytes of hex, before anything else.
    let mut req = OutgoingPair::new(NOW, [0x11; 32], None, now);
    assert_eq!(req.on_nonce(&json!({ "pairNonce": "xyz" }), KEY_R, KEY_S, now), Err(PairError::Malformed));
    assert!(!req.is_revealed(), "a malformed nonce reveals nothing");
    assert!(req.reveal_body().is_none());
    // The reveal is only checked against a commitment the responder holds; the transport ignores a reveal
    // with no IncomingPair at all, and the requester never reveals before a nonce (reveal_body is None).
}

#[test]
fn v2_steps_after_their_deadline_are_refused() {
    let start = Instant::now();
    let mut req = OutgoingPair::new(NOW, [0x11; 32], None, start);
    let mut resp = IncomingPair::from_request(&req.request_body(), NOW, [0x22; 32], false, start).unwrap();
    let late = start + PAIR_NONCE_TIMEOUT + Duration::from_millis(1);
    assert!(req.nonce_overdue(late));
    assert_eq!(req.on_nonce(&resp.nonce_body(), KEY_R, KEY_S, late), Err(PairError::Expired));

    let mut req = OutgoingPair::new(NOW, [0x11; 32], None, start);
    req.on_nonce(&resp.nonce_body(), KEY_R, KEY_S, start).unwrap();
    let late = start + PAIR_REVEAL_TIMEOUT + Duration::from_millis(1);
    assert!(resp.reveal_overdue(late));
    assert_eq!(resp.on_reveal(&req.reveal_body().unwrap(), KEY_S, KEY_R, late), Err(PairError::Expired));
    assert!(!resp.is_revealed());
    // Once revealed, nothing is overdue: the user takes as long as they like to compare.
    assert!(!req.nonce_overdue(start + Duration::from_secs(3600)));
}

#[test]
fn v2_the_responder_nonce_is_fresh_each_time() {
    use crate::core::pairing::random_nonce;
    assert_ne!(random_nonce(), random_nonce());
}

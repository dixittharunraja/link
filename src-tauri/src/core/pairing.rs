use std::collections::HashMap;

use sha2::{Digest, Sha256};

// The pairing code also covers the requester's pair-request timestamp (Unix seconds). A device in the middle
// that could pick any timestamp could try billions of them until the code it shows one side matches the
// code the other side shows, so a request is only taken when its timestamp is within this many seconds
// of this device's clock, which leaves it a few hundred choices instead of an unlimited number.
pub const PAIR_TIMESTAMP_WINDOW_SECS: i64 = 120;

/// Whether a pair request's timestamp (seconds) is close enough to `now_secs`.
pub fn timestamp_is_fresh(timestamp: i64, now_secs: i64) -> bool {
    timestamp.checked_sub(now_secs).is_some_and(|d| d.abs() <= PAIR_TIMESTAMP_WINDOW_SECS)
}

/// Remembers the timestamps of recent pair requests, and which certificate sent each, so the same
/// timestamp cannot be offered again by another certificate (trying many keys under one timestamp).
/// The same certificate repeating its timestamp is a resend of the same request (a connection that
/// was replaced while the request was pending) and is allowed.
#[derive(Default)]
pub struct PairReplayGuard {
    seen: HashMap<i64, String>,
}

impl PairReplayGuard {
    /// Whether to take a request with `timestamp` from the certificate with `fingerprint`; records it.
    pub fn admit(&mut self, fingerprint: &str, timestamp: i64, now_secs: i64) -> bool {
        // Anything outside the freshness window can never be offered again, so it need not be kept.
        self.seen.retain(|ts, _| timestamp_is_fresh(*ts, now_secs));
        if !timestamp_is_fresh(timestamp, now_secs) {
            return false;
        }
        match self.seen.get(&timestamp) {
            Some(known) => known == fingerprint,
            None => {
                self.seen.insert(timestamp, fingerprint.to_string());
                true
            }
        }
    }
}

// ---- Pairing v2: commit-reveal with a nonce from each side (on the wire; wire spec D2) ----
//
// With v1 the requester alone picked the salt after it had seen both keys. In v2 each side adds 32
// random bytes and the requester commits to its own before it sees the responder's, so neither side
// (nor anyone between them) can steer the code: a device in the middle gets one guess per pairing,
// a 2^-32 chance with 8 hex digits.
//
//   1. requester -> { pair: true, timestamp, v: 2, commit: hex(SHA-256(PAIR_COMMIT_LABEL || N_r)), token? }
//   2. responder -> { pairNonce: hex(N_s) }       (after the D1 checks and QR admission; no prompt yet)
//   3. requester -> { pairReveal: hex(N_r) }      (then shows the code)
//   4. responder checks the commitment ({ pair: false } on a mismatch), then prompts with the code
//   5. accept { pair: true } / refuse { pair: false } as before
//
// A request without v: 2 is refused with { pair: false, error: "version" }: taking it would let a device
// in the middle strip the version and fall back to v1. OutgoingPair and IncomingPair hold each side's
// state; core/transport.rs and LinkPairingHandler.java (with LinkPairingProtocol.java) drive them.

use std::time::{Duration, Instant};

use serde_json::{json, Value};

pub const PAIR_COMMIT_LABEL: &[u8] = b"link.pair.v2 commit";
pub const PAIR_CODE_LABEL: &[u8] = b"link.pair.v2 code";
/// The pairing protocol this build speaks, sent as `v` in a pair request.
pub const PAIR_PROTOCOL_VERSION: u64 = 2;
/// How long the requester waits for the responder's nonce. An older Link never sends one, so this is
/// also how long it takes to tell the user the other device needs an update.
pub const PAIR_NONCE_TIMEOUT: Duration = Duration::from_secs(10);
/// How long the responder waits for the requester's reveal after sending its nonce.
pub const PAIR_REVEAL_TIMEOUT: Duration = Duration::from_secs(30);
/// The `error` of a refusal sent because the request was not v2.
pub const PAIR_ERROR_VERSION: &str = "version";
pub const PAIR_VERSION_MISMATCH_MESSAGE: &str =
    "The other device runs a different version of Link. Update Link on both devices, then pair again.";

/// Why a pairing step was refused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PairError {
    /// The request does not speak v2 (an older Link, or a version stripped on the way).
    VersionMismatch,
    /// A field is missing or is not 64 hex digits.
    Malformed,
    /// The revealed nonce does not match the commitment.
    WrongReveal,
    /// The step came after its deadline.
    Expired,
    /// The step does not fit the current state (a second nonce or reveal).
    OutOfOrder,
}

/// 32 bytes from the system's secure random source.
pub fn random_nonce() -> [u8; 32] {
    use aws_lc_rs::rand::SecureRandom;
    let mut nonce = [0u8; 32];
    aws_lc_rs::rand::SystemRandom::new().fill(&mut nonce).expect("system random source");
    nonce
}

/// Exactly 64 hex digits (either case) as 32 bytes.
fn parse_hex32(value: Option<&Value>) -> Option<[u8; 32]> {
    let text = value?.as_str()?;
    if text.len() != 64 {
        return None;
    }
    let mut out = [0u8; 32];
    hex::decode_to_slice(text, &mut out).ok()?;
    Some(out)
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// The requester's commitment to its nonce, as lowercase hex.
pub fn pair_commitment(requester_nonce: &[u8; 32]) -> String {
    hex::encode(commitment_bytes(requester_nonce))
}

fn commitment_bytes(requester_nonce: &[u8; 32]) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(PAIR_COMMIT_LABEL);
    hasher.update(requester_nonce);
    hasher.finalize().into()
}

/// The v2 code: first 8 uppercase hex chars of
/// SHA-256(PAIR_CODE_LABEL || u32be(len Kmax) || Kmax || u32be(len Kmin) || Kmin || u64be(timestamp) || N_requester || N_responder).
pub fn compute_verification_code_v2(key_der_a: &[u8], key_der_b: &[u8], timestamp: i64, requester_nonce: &[u8; 32], responder_nonce: &[u8; 32]) -> String {
    let (max_k, min_k) = if key_der_a >= key_der_b { (key_der_a, key_der_b) } else { (key_der_b, key_der_a) };
    let mut hasher = Sha256::new();
    hasher.update(PAIR_CODE_LABEL);
    // Length-prefixed: the keys have variable length, so without it two key pairs could hash alike.
    hasher.update((max_k.len() as u32).to_be_bytes());
    hasher.update(max_k);
    hasher.update((min_k.len() as u32).to_be_bytes());
    hasher.update(min_k);
    hasher.update((timestamp as u64).to_be_bytes());
    hasher.update(requester_nonce);
    hasher.update(responder_nonce);
    hex::encode(hasher.finalize()).to_uppercase().chars().take(8).collect()
}

/// The pair request this device sent and has not seen through yet.
#[derive(Clone)]
pub struct OutgoingPair {
    pub timestamp: i64,
    nonce: [u8; 32],
    token: Option<String>,
    responder_nonce: Option<[u8; 32]>,
    started: Instant,
}

impl OutgoingPair {
    pub fn new(timestamp: i64, nonce: [u8; 32], token: Option<String>, now: Instant) -> Self {
        Self { timestamp, nonce, token, responder_nonce: None, started: now }
    }

    /// Step 1.
    pub fn request_body(&self) -> Value {
        let mut body = json!({
            "pair": true,
            "timestamp": self.timestamp,
            "v": PAIR_PROTOCOL_VERSION,
            "commit": pair_commitment(&self.nonce),
        });
        if let Some(token) = &self.token {
            body["token"] = token.clone().into();
        }
        body
    }

    /// The request again, for a connection that replaced the one it went out on. Without the QR token: that
    /// was used up by the first one, and the responder recognises the repeat by its commitment.
    pub fn resend_body(&self) -> Value {
        let mut body = self.request_body();
        if let Some(fields) = body.as_object_mut() {
            fields.remove("token");
        }
        body
    }

    /// Step 3, once the responder's nonce is in.
    pub fn reveal_body(&self) -> Option<Value> {
        self.responder_nonce.map(|_| json!({ "pairReveal": hex::encode(self.nonce) }))
    }

    /// Whether the nonces were exchanged, so an accept from the peer may be taken.
    pub fn is_revealed(&self) -> bool {
        self.responder_nonce.is_some()
    }

    /// Whether the responder's nonce is overdue.
    pub fn nonce_overdue(&self, now: Instant) -> bool {
        !self.is_revealed() && now.saturating_duration_since(self.started) > PAIR_NONCE_TIMEOUT
    }

    /// Step 2 arrived: takes the responder's nonce and returns the code to show. Only the first nonce is
    /// taken, so the code cannot change once it is on screen.
    pub fn on_nonce(&mut self, body: &Value, my_key: &[u8], peer_key: &[u8], now: Instant) -> Result<String, PairError> {
        if self.responder_nonce.is_some() {
            return Err(PairError::OutOfOrder);
        }
        if self.nonce_overdue(now) {
            return Err(PairError::Expired);
        }
        let responder_nonce = parse_hex32(body.get("pairNonce")).ok_or(PairError::Malformed)?;
        self.responder_nonce = Some(responder_nonce);
        Ok(compute_verification_code_v2(my_key, peer_key, self.timestamp, &self.nonce, &responder_nonce))
    }
}

/// A pair request this device received and has not answered yet.
#[derive(Clone)]
pub struct IncomingPair {
    pub timestamp: i64,
    commit: [u8; 32],
    nonce: [u8; 32],
    requester_nonce: Option<[u8; 32]>,
    /// The requester presented this device's QR token.
    pub via_qr: bool,
    started: Instant,
}

impl IncomingPair {
    /// Whether a pair request is v2. Checked before anything is spent on it (such as a QR token).
    pub fn speaks_v2(body: &Value) -> bool {
        body.get("v").and_then(Value::as_u64) == Some(PAIR_PROTOCOL_VERSION)
    }

    /// Step 1 arrived (after the D1 checks and QR admission). Refuses a request that is not v2.
    pub fn from_request(body: &Value, timestamp: i64, nonce: [u8; 32], via_qr: bool, now: Instant) -> Result<Self, PairError> {
        if !Self::speaks_v2(body) {
            return Err(PairError::VersionMismatch);
        }
        let commit = parse_hex32(body.get("commit")).ok_or(PairError::Malformed)?;
        Ok(Self { timestamp, commit, nonce, requester_nonce: None, via_qr, started: now })
    }

    /// Whether `body` repeats this request (resent on a connection that replaced the first one).
    pub fn is_same_request(&self, body: &Value, timestamp: i64) -> bool {
        timestamp == self.timestamp && parse_hex32(body.get("commit")).is_some_and(|c| constant_time_eq(&c, &self.commit))
    }

    /// Step 2.
    pub fn nonce_body(&self) -> Value {
        json!({ "pairNonce": hex::encode(self.nonce) })
    }

    /// Whether the reveal was checked, so the user has seen the code and may accept.
    pub fn is_revealed(&self) -> bool {
        self.requester_nonce.is_some()
    }

    /// Whether the reveal is overdue (the request is then dropped).
    pub fn reveal_overdue(&self, now: Instant) -> bool {
        !self.is_revealed() && now.saturating_duration_since(self.started) > PAIR_REVEAL_TIMEOUT
    }

    /// Step 3 arrived: checks the revealed nonce against the commitment and returns the code to show.
    pub fn on_reveal(&mut self, body: &Value, my_key: &[u8], peer_key: &[u8], now: Instant) -> Result<String, PairError> {
        if self.requester_nonce.is_some() {
            return Err(PairError::OutOfOrder);
        }
        if self.reveal_overdue(now) {
            return Err(PairError::Expired);
        }
        let requester_nonce = parse_hex32(body.get("pairReveal")).ok_or(PairError::Malformed)?;
        if !constant_time_eq(&commitment_bytes(&requester_nonce), &self.commit) {
            return Err(PairError::WrongReveal);
        }
        self.requester_nonce = Some(requester_nonce);
        Ok(compute_verification_code_v2(my_key, peer_key, self.timestamp, &requester_nonce, &self.nonce))
    }
}

// Sealing for the UDP input relay (core/input_relay.rs). Every datagram is encrypted and
// authenticated with ChaCha20-Poly1305 under a key derived from the session's input token, the secret
// the receiver hands the sender over an already authenticated TLS channel ("link.input.token" for a
// paired device, "inputToken" in a guest's or controller's "admitted" message). The token itself never
// goes on the UDP wire. Each receiver issues its own token, so the two directions use different keys.
//
//   key    = HKDF-SHA256(salt = "link.input.v1", ikm = UTF-8 bytes of the token, info = "link.input.v1 key", 32 bytes)
//   key id = HKDF-SHA256(same salt and ikm,                               info = "link.input.v1 id", 8 bytes)
//   datagram = 0x01 | key id (8) | counter (u64 big-endian, 8) | ciphertext | tag (16)
//   nonce    = 4 zero bytes | counter (u64 big-endian)
//   AAD      = the first 17 bytes (version, key id, counter)
//
// The sender numbers its datagrams 1, 2, 3... per token and never reuses a number; the receiver
// takes each number at most once (ReplayWindow). The Android side implements the same format
// (LinkInputRelay.java and the guest / joystick clients); the fixed vector in core/tests/input_crypto.rs
// pins it down.

use aws_lc_rs::aead::{Aad, LessSafeKey, Nonce, UnboundKey, CHACHA20_POLY1305};
use aws_lc_rs::hkdf::{KeyType, Salt, HKDF_SHA256};

pub const VERSION: u8 = 0x01;
pub const HEADER_LEN: usize = 1 + 8 + 8;
pub const TAG_LEN: usize = 16;
pub const HKDF_SALT: &[u8] = b"link.input.v1";
pub const INFO_KEY: &[u8] = b"link.input.v1 key";
pub const INFO_ID: &[u8] = b"link.input.v1 id";
/// How far behind the newest counter a datagram may arrive (UDP reorders) and still be taken once.
pub const REPLAY_WINDOW: u64 = 64;

struct Len(usize);

impl KeyType for Len {
    fn len(&self) -> usize {
        self.0
    }
}

fn hkdf(ikm: &[u8], info: &[u8], out: &mut [u8]) {
    let prk = Salt::new(HKDF_SHA256, HKDF_SALT).extract(ikm);
    // Only fails for an output longer than 255 hash lengths; ours are 8 and 32 bytes.
    prk.expand(&[info], Len(out.len())).and_then(|okm| okm.fill(out)).expect("HKDF output length");
}

/// The key and key id derived from one input token.
pub struct InputKey {
    key: LessSafeKey,
    pub id: [u8; 8],
}

impl InputKey {
    pub fn derive(token: &str) -> Self {
        let mut key_bytes = [0u8; 32];
        hkdf(token.as_bytes(), INFO_KEY, &mut key_bytes);
        let mut id = [0u8; 8];
        hkdf(token.as_bytes(), INFO_ID, &mut id);
        let key = LessSafeKey::new(UnboundKey::new(&CHACHA20_POLY1305, &key_bytes).expect("32-byte ChaCha20-Poly1305 key"));
        Self { key, id }
    }

    fn header(&self, counter: u64) -> [u8; HEADER_LEN] {
        let mut header = [0u8; HEADER_LEN];
        header[0] = VERSION;
        header[1..9].copy_from_slice(&self.id);
        header[9..17].copy_from_slice(&counter.to_be_bytes());
        header
    }

    /// One datagram carrying `line`, numbered `counter` (never 0, never reused with this key).
    pub fn seal(&self, counter: u64, line: &str) -> Vec<u8> {
        let header = self.header(counter);
        let mut out = Vec::with_capacity(HEADER_LEN + line.len() + TAG_LEN);
        out.extend_from_slice(&header);
        let mut body = line.as_bytes().to_vec();
        self.key
            .seal_in_place_append_tag(nonce(counter), Aad::from(&header), &mut body)
            .expect("ChaCha20-Poly1305 seal of a short line");
        out.extend_from_slice(&body);
        out
    }

    /// The counter and line of a datagram sealed with this key, or None when it is not one (wrong
    /// version or key, too short, altered, not UTF-8). Says nothing about replays: see ReplayWindow.
    pub fn open(&self, datagram: &[u8]) -> Option<(u64, String)> {
        if datagram.len() <= HEADER_LEN + TAG_LEN || datagram[0] != VERSION || datagram[1..9] != self.id {
            return None;
        }
        let counter = u64::from_be_bytes(datagram[9..17].try_into().ok()?);
        if counter == 0 {
            return None;
        }
        let mut body = datagram[HEADER_LEN..].to_vec();
        let plain = self.key.open_in_place(nonce(counter), Aad::from(&datagram[..HEADER_LEN]), &mut body).ok()?;
        String::from_utf8(plain.to_vec()).ok().map(|line| (counter, line))
    }
}

fn nonce(counter: u64) -> Nonce {
    let mut bytes = [0u8; 12];
    bytes[4..].copy_from_slice(&counter.to_be_bytes());
    Nonce::assume_unique_for_key(bytes)
}

/// The key id a datagram names, for finding its key before opening it.
pub fn key_id_of(datagram: &[u8]) -> Option<[u8; 8]> {
    if datagram.len() <= HEADER_LEN + TAG_LEN || datagram[0] != VERSION {
        return None;
    }
    datagram[1..9].try_into().ok()
}

/// Which counters a receiver has taken under one key: the highest so far and, as bits, which of the
/// REPLAY_WINDOW below it. A counter is taken once; one older than the window is refused.
#[derive(Default, Clone, Debug)]
pub struct ReplayWindow {
    highest: u64,
    seen: u64,
}

impl ReplayWindow {
    /// Whether `counter` is new; records it when it is. Call only for a datagram that opened.
    pub fn accept(&mut self, counter: u64) -> bool {
        if counter == 0 {
            return false;
        }
        if counter > self.highest {
            let shift = counter - self.highest;
            self.seen = if shift >= REPLAY_WINDOW { 0 } else { self.seen << shift };
            // Bit 0 stands for `highest` itself.
            self.seen |= 1;
            self.highest = counter;
            return true;
        }
        let back = self.highest - counter;
        if back >= REPLAY_WINDOW {
            return false;
        }
        let bit = 1u64 << back;
        if self.seen & bit != 0 {
            return false;
        }
        self.seen |= bit;
        true
    }
}

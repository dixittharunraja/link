// When a stream needs a keyframe and what bitrate it gets: decided here, for every platform's encoder, from the
// viewer's feedback. Pure, so it is tested with made-up clocks.

use super::*;

/// The keyframe and bitrate decisions of one stream.
pub(crate) struct Steering {
    started: Instant,
    last_keyframe: Instant,
    /// The bitrate the encoder was last given, and for which picture size.
    bitrate: Option<(u32, (u32, u32))>,
}

impl Steering {
    /// A stream whose first picture (a keyframe) is being made at `now`.
    pub(crate) fn new(now: Instant) -> Self {
        Self { started: now, last_keyframe: now, bitrate: None }
    }

    /// Whether the viewer is past connecting and known to report (so it asks for keyframes itself).
    pub(crate) fn settled(&self, now: Instant, seen: bool) -> bool {
        seen && now.duration_since(self.started) >= START_PHASE
    }

    /// How long a stream goes without a keyframe: often while the viewer connects, rarely once it is known to ask
    /// for one itself.
    fn interval(&self, now: Instant, settled: bool) -> Duration {
        match (now.duration_since(self.started) < START_PHASE, settled) {
            (true, _) => KEYFRAME_INTERVAL_AT_START,
            (false, true) => KEYFRAME_INTERVAL_WITH_FEEDBACK,
            (false, false) => KEYFRAME_INTERVAL,
        }
    }

    /// Whether to ask for a keyframe now: the viewer asked (answered at most once per request gap), a picture was
    /// dropped, or the interval passed. Asking counts as sending one.
    pub(crate) fn keyframe(&mut self, now: Instant, settled: bool, asked: bool, dropped: bool) -> bool {
        let since = now.duration_since(self.last_keyframe);
        let due = (asked && since >= KEYFRAME_REQUEST_GAP) || dropped || since >= self.interval(now, settled);
        if due {
            self.last_keyframe = now;
        }
        due
    }

    /// When `keyframe` should next be asked, if nothing else happens first.
    pub(crate) fn next_check(&self, now: Instant, settled: bool, asked: bool) -> Instant {
        let gap = if asked { KEYFRAME_REQUEST_GAP } else { self.interval(now, settled) };
        (self.last_keyframe + gap).max(now)
    }

    /// The bitrate to give the encoder for `wanted` at `size`; None when it is within 2 % of what it has.
    pub(crate) fn bitrate(&mut self, wanted: u32, size: (u32, u32)) -> Option<u32> {
        if self.bitrate.is_some_and(|(bps, at)| at == size && bps.abs_diff(wanted) < wanted / 50) {
            return None;
        }
        self.bitrate = Some((wanted, size));
        Some(wanted)
    }
}

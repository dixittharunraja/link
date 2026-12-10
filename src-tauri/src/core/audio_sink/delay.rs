// The buffer between this PC's own captured sound and one extra output it is copied to (local outputs).
//
// Every output runs on its own clock, so a copy slowly gains on or falls behind the capture (a few hundred
// parts per million, tens of milliseconds an hour). Small drift is corrected by dropping or repeating
// one frame now and then, which is inaudible at SLIP_EVERY_FRAMES; a bigger gap (the user moved the
// delay slider, or the output stalled) is closed at once, because sliding there would take minutes.
// The listener's delay sits on top of a small base buffer that absorbs the capture's and the output's
// period timing.

use std::collections::VecDeque;

const BASE_MS: u32 = 30;
pub(crate) const MAX_DELAY_MS: u32 = 500;
// Within this of the target, nothing is done: the queue swings by a period or so as chunks arrive.
const TOLERANCE_MS: u32 = 5;
// Beyond this, the queue jumps to the target instead of sliding to it.
const JUMP_MS: u32 = 40;
// One frame in this many is dropped or repeated: 0.1%, far below what anyone hears, and ten times
// faster than any output's clock drifts.
const SLIP_EVERY_FRAMES: u32 = 1_000;
// How quickly the averaged fill follows the real one, per pull (about one output period).
const AVERAGE_WEIGHT: f64 = 0.02;

pub(crate) struct DelayLine {
    rate: u32,
    channels: usize,
    queue: VecDeque<f32>,
    // In frames, smoothed: one pull's fill swings by a period, which is not drift.
    average: f64,
    since_slip: u32,
    playing: bool,
    last_frame: Vec<f32>,
}

impl DelayLine {
    pub(crate) fn new(rate: u32, channels: usize) -> Self {
        let channels = channels.max(1);
        Self { rate: rate.max(1), channels, queue: VecDeque::new(), average: 0.0, since_slip: 0, playing: false, last_frame: vec![0.0; channels] }
    }

    fn frames(&self, ms: u32) -> usize {
        (self.rate as u64 * ms as u64 / 1000) as usize
    }

    pub(crate) fn queued_frames(&self) -> usize {
        self.queue.len() / self.channels
    }

    /// The fill the output aims for with an extra `delay_ms`.
    pub(crate) fn target_frames(&self, delay_ms: u32) -> usize {
        self.frames(BASE_MS + delay_ms.min(MAX_DELAY_MS))
    }

    /// Queues captured interleaved samples.
    pub(crate) fn push(&mut self, samples: &[f32]) {
        let whole = samples.len() - samples.len() % self.channels;
        self.queue.extend(&samples[..whole]);
        // Nobody pulls while an output is unplugged; what piles up meanwhile is stale.
        let cap = self.frames(BASE_MS + MAX_DELAY_MS + 2 * JUMP_MS) * self.channels;
        if self.queue.len() > cap {
            let excess = self.queue.len() - cap;
            self.queue.drain(..excess - excess % self.channels);
        }
    }

    /// Fills `out` (interleaved, whole frames) with audio `delay_ms` behind the capture, at `gain`.
    pub(crate) fn pull(&mut self, out: &mut [f32], gain: f32, delay_ms: u32) {
        let channels = self.channels;
        let target = self.target_frames(delay_ms);
        let queued = self.queued_frames();
        if !self.playing {
            if queued < target {
                out.fill(0.0);
                return;
            }
            self.playing = true;
            self.average = queued as f64;
        }
        let jump = self.frames(JUMP_MS);
        if queued > target + jump {
            self.queue.drain(..(queued - target) * channels);
            self.average = target as f64;
        } else if queued + jump < target {
            // Wait (in silence) until the longer delay has built up.
            self.playing = false;
            out.fill(0.0);
            return;
        }
        self.average += (self.queued_frames() as f64 - self.average) * AVERAGE_WEIGHT;
        let tolerance = self.frames(TOLERANCE_MS) as f64;
        let ahead = self.average > target as f64 + tolerance;
        let behind = self.average + tolerance < target as f64;

        let wanted = out.len() / channels;
        let mut written = 0;
        while written < wanted {
            self.since_slip += 1;
            let slip = self.since_slip >= SLIP_EVERY_FRAMES && (ahead || behind);
            if slip {
                self.since_slip = 0;
                if ahead && self.queued_frames() > 1 {
                    self.queue.drain(..channels);
                }
            }
            let repeat = slip && behind;
            if !repeat {
                if self.queued_frames() == 0 {
                    // Ran dry: refill to the target before playing again, rather than crackle.
                    self.playing = false;
                    break;
                }
                for (slot, sample) in self.last_frame.iter_mut().zip(self.queue.drain(..channels)) {
                    *slot = sample;
                }
            }
            for (slot, sample) in out[written * channels..(written + 1) * channels].iter_mut().zip(&self.last_frame) {
                *slot = (sample * gain).clamp(-1.0, 1.0);
            }
            written += 1;
        }
        out[written * channels..].fill(0.0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATE: u32 = 48_000;
    const PERIOD: usize = 480;

    fn ramp(start: usize, frames: usize) -> Vec<f32> {
        (start..start + frames).flat_map(|i| [i as f32 / 1e6, i as f32 / 1e6]).collect()
    }

    #[test]
    fn waits_for_base_plus_delay_then_plays_in_order() {
        let mut line = DelayLine::new(RATE, 2);
        let mut out = vec![1.0; PERIOD * 2];
        line.push(&ramp(0, PERIOD * 5));
        line.pull(&mut out, 1.0, 50);
        assert!(out.iter().all(|&s| s == 0.0), "50 ms queued is under 30 + 50 ms");
        line.push(&ramp(PERIOD * 5, PERIOD * 4));
        line.pull(&mut out, 1.0, 50);
        assert_eq!(out[0], 0.0);
        assert_eq!(out[2], 1.0 / 1e6);
    }

    #[test]
    fn a_copy_whose_output_runs_slow_drops_frames_back_to_the_target() {
        let mut line = DelayLine::new(RATE, 2);
        let target = line.target_frames(0);
        let mut out = vec![0.0; PERIOD * 2];
        let mut fed = 0;
        // The capture delivers 0.05% more than the output plays (worse than real clocks), for a minute:
        // 30 ms in all, which slipping alone must absorb, never reaching a jump.
        for i in 0..6_000 {
            let extra = if i % 200 == 0 { 48 } else { 0 };
            line.push(&ramp(fed, PERIOD + extra));
            fed += PERIOD + extra;
            line.pull(&mut out, 1.0, 0);
        }
        let queued = line.queued_frames() as i64;
        let bound = (line.frames(TOLERANCE_MS) + PERIOD * 2) as i64;
        assert!((queued - target as i64).abs() <= bound, "queue {queued} drifted from {target}");
    }

    #[test]
    fn moving_the_delay_slider_jumps_rather_than_slides() {
        let mut line = DelayLine::new(RATE, 2);
        let mut out = vec![0.0; PERIOD * 2];
        line.push(&ramp(0, RATE as usize / 2));
        line.pull(&mut out, 1.0, 400);
        line.pull(&mut out, 1.0, 0);
        assert!(line.queued_frames() <= line.target_frames(0), "a shorter delay drops the backlog at once");
        line.pull(&mut out, 1.0, 300);
        assert!(out.iter().all(|&s| s == 0.0), "a longer delay waits in silence until it has built up");
    }

    #[test]
    fn an_unplugged_output_does_not_hoard_audio() {
        let mut line = DelayLine::new(RATE, 2);
        line.push(&ramp(0, RATE as usize * 10));
        assert!(line.queued_frames() <= line.frames(BASE_MS + MAX_DELAY_MS + 2 * JUMP_MS));
    }
}

// Input applied to this device: pointer, keys, text, the presenter's dot, vibration.

/// A screen's size in pixels.
#[derive(Debug, Clone, Copy, PartialEq, uniffi::Record)]
pub struct ScreenSize {
    pub width: f64,
    pub height: f64,
}

/// Input a paired device or guest sends, applied to this device: pointer, keys and text, the presenter's dot,
/// vibration. Events arrive already parsed and permission-checked (core/input_line.rs); `input` is on the hot
/// path (every touchpad move) and must return at once.
#[uniffi::export(with_foreign)]
pub trait Controls: Send + Sync {
    fn input(&self, event: crate::core::input_line::InputEvent);
    /// The screen input lands on; None when unknown.
    fn screen_size(&self) -> Option<ScreenSize>;
    /// Moves the presenter's dot by a fraction of the screen, showing it.
    fn presenter_move(&self, dx: f64, dy: f64);
    fn presenter_stop(&self);
    /// Whether the presenter's dot may be drawn over other apps.
    fn overlay_allowed(&self) -> bool;
    /// Asks the user to let the dot be drawn over other apps.
    fn request_overlay(&self);
    /// Vibrates at `amplitude` (0 stops) for `duration_ms`.
    fn vibrate(&self, amplitude: u8, duration_ms: u32);
}

/// A platform that cannot inject input: events are dropped.
pub struct NoControls;

impl Controls for NoControls {
    fn input(&self, _event: crate::core::input_line::InputEvent) {}
    fn screen_size(&self) -> Option<ScreenSize> {
        None
    }
    fn presenter_move(&self, _dx: f64, _dy: f64) {}
    fn presenter_stop(&self) {}
    fn overlay_allowed(&self) -> bool {
        false
    }
    fn request_overlay(&self) {}
    fn vibrate(&self, _amplitude: u8, _duration_ms: u32) {}
}

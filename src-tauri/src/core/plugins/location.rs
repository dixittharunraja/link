// Locate's answers (link.location), the same on every platform: a position comes from the platform's
// Device::locate (platform/windows/location.rs on a PC); these are the reasons there is none.

use serde_json::{json, Value};

/// Why no position could be given; the wire names match Android's.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Unavailable {
    /// Windows refuses location to desktop apps (Settings, Privacy, Location).
    NoPermission,
    /// Location services are switched off.
    Off,
    /// Nothing answered in time.
    NoFix,
}

impl Unavailable {
    pub fn status(self) -> &'static str {
        match self {
            Unavailable::NoPermission => "noPermission",
            Unavailable::Off => "off",
            Unavailable::NoFix => "unavailable",
        }
    }
}

pub fn status_body(status: &str) -> Value {
    json!({ "status": status })
}

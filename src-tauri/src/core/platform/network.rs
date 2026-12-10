// The host's network stack: multicast locks, and devices coming and going.

/// What the core asks of the host's network stack.
#[uniffi::export(with_foreign)]
pub trait Network: Send + Sync {
    /// Hold (true) or let go of (false) what lets this device hear other devices' broadcasts. On a phone that
    /// is the Wi-Fi multicast lock, which keeps the radio waking for every broadcast on the network, so the
    /// core asks for it only while it is looking for someone.
    fn set_multicast(&self, wanted: bool);
}

/// Hears devices come and go (the phone's share shortcuts: core/peer_watch.rs).
#[uniffi::export(with_foreign)]
pub trait PeerWatch: Send + Sync {
    /// A device connected (true) or went away (false).
    fn on_peer(&self, device_id: String, connected: bool);
}

/// A platform that hears broadcasts without asking (a PC).
pub struct NoNetwork;

impl Network for NoNetwork {
    fn set_multicast(&self, _wanted: bool) {}
}

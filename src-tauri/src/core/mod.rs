// The UI-facing error lives at the crate root so the Android build (which has no core) shares it.
pub(crate) use crate::error;
pub mod events;
pub mod runtime;
pub mod platform;
pub mod identity;
pub mod trust;
pub mod pairing;
pub mod pairing_window;
pub mod ratelimit;
pub mod input_crypto;
pub mod pool;
pub mod tailnet;
pub mod packet;
pub mod discovery;
pub mod mdns;
pub mod transport;
pub mod handlers;
pub mod peer_watch;
pub mod speedtest;
pub mod share;
pub mod pinned_accept;
pub mod picked;
#[cfg(desktop)]
pub mod sendto;
pub mod fs_client;

pub mod permissions;
pub mod plugins;
pub mod host;
pub mod device;
pub mod mirror;
pub mod settings;
pub mod input_line;
pub mod input_relay;
pub mod fs_server;
pub mod fs_stream;
pub mod fs_transfer;
pub mod photos;
pub mod mount;
pub mod guest;
pub mod input_guest;
#[cfg(desktop)]
pub mod joystick;
pub mod joystick_client;
pub mod walkie_talkie;
pub mod portal;
pub mod audio_sink;
#[cfg(desktop)]
pub mod camera_rx;
#[cfg(desktop)]
pub mod openh264_lib;
pub mod rtc_share;
pub mod reconnect;
pub mod internet;

// Unit tests for trust, permissions, pairing codes and wire parsing (cargo test --lib).
#[cfg(test)]
mod tests;

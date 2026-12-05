// The UI-facing error lives at the crate root so the Android build (which has no core) shares it.
pub(crate) use crate::error;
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
pub mod speedtest;
pub mod share;
pub mod pinned_accept;
pub mod picked;
pub mod sendto;
pub mod sysevents;
pub mod fs_client;

pub mod permissions;
pub mod plugins;
pub mod host;
pub mod settings;
pub mod input_relay;
pub mod presenter;
pub mod fs_server;
pub mod fs_stream;
pub mod fs_transfer;
pub mod photos;
pub mod mount;
pub mod guest;
pub mod input_guest;
pub mod joystick;
pub mod walkie_talkie;
pub mod portal;
pub mod audio_sink;
pub mod camera_rx;
pub mod openh264_lib;
pub mod h264_encoder;
pub mod rtc_share;
pub mod screen_capture;
pub mod cursor;
pub mod display_helper;
pub mod reconnect;
pub mod internet;

// Unit tests for trust, permissions, pairing codes and wire parsing (cargo test --lib).
#[cfg(test)]
mod tests;

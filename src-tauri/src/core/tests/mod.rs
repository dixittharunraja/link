// Unit tests for the parts of the core that decide who is trusted, what a paired device may do, and how
// messages are read off the wire. They run with `cargo test --lib` and need no network or devices.
//
// Wire values (the pairing code, packet bodies) are checked against vectors computed independently of this
// code, so a test cannot pass by agreeing with itself.

mod helpers;

#[cfg(windows)]
mod cursor;
#[cfg(windows)]
mod watch_burst;
mod discovery;
mod identity;
mod packet;
mod pairing;
mod permissions;
mod remote_input;
mod settings;
mod signalling;
mod trust;
mod pairing_window;
mod tailnet;
mod pool;
mod guest;
mod mdns;
mod transport;
mod input_crypto;
mod fs_paths;
mod fs_scope;
mod fs_connect;
mod open_external;
mod ratelimit;
mod transport_tls;
mod picked;
mod fs_stream;
mod fs_transfer_platform;
mod share;
mod portal;
mod dispatch;
mod local_tokens;
mod audio_join;
mod protocol_contract;
mod events;
mod no_tauri;
mod runtime;
mod ffi;
mod key_protection;
mod peer_watch;
mod platform_storage;
mod input_line;
mod controls;
mod device_platform;
mod phone_features;
mod input_send;
mod joystick_client;
mod audio_platform;
mod video_platform;
mod platform_os;
mod tunnel;

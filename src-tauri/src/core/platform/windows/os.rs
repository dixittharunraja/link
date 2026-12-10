// Windows' answers to the OS steps shared code takes (platform::os). platform/fallback.rs has the same names for
// an OS without its own folder; keep the two in step.

pub use super::fs_paths::path_syntax;
pub use super::gamepad::run as run_gamepads;
pub use super::process::{no_window, shell_command};
pub use super::screensaver::keep_display_on;
pub use super::sendto::apply_send_to;
pub use super::text_focus::watch as watch_text_focus;
pub use super::thumbnail::thumbnail as system_thumbnail;

use std::sync::Arc;

use crate::core::openh264_lib::Build;
use crate::core::platform::{KeyProtection, Platform};

/// The desktop app's adapters on Windows (desktop.rs adds its folders and capability report).
pub fn desktop_platform(config_dir: &std::path::Path) -> Platform {
    Platform {
        storage: Arc::new(super::WindowsStorage),
        shell: Arc::new(super::WindowsShell),
        controls: Arc::new(super::WindowsControls),
        audio: Arc::new(super::WindowsAudio::default()),
        video: Arc::new(super::WindowsVideo::new(config_dir.to_path_buf())),
        device: Arc::new(super::WindowsDevice::new()),
        drivers: super::drivers(),
        ..Default::default()
    }
}

/// The identity key, sealed with DPAPI for this Windows user.
pub fn desktop_keys() -> Arc<dyn KeyProtection> {
    Arc::new(super::Dpapi)
}

/// Where the Tailscale CLI is, in the order tried.
/// The run command a new install starts with: (key, name, command).
pub const STARTER_COMMANDS: &[(&str, &str, &str)] = &[("notepad", "Open Notepad", "notepad.exe")];

/// The virtual controllers run on ViGEm (gamepad.rs), so this PC can host joystick guests.
pub const HOSTS_GAMEPADS: bool = true;

/// A failure the app cannot start past, in a message box: there is no window yet to show it in.
pub fn show_fatal(message: &str) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK};
    let wide = |s: &str| s.encode_utf16().chain(std::iter::once(0)).collect::<Vec<u16>>();
    let (text, title) = (wide(message), wide("Link"));
    // SAFETY: both strings are NUL-terminated UTF-16 that outlive the call; no owner window.
    unsafe { MessageBoxW(std::ptr::null_mut(), text.as_ptr(), title.as_ptr(), MB_OK | MB_ICONERROR) };
}

pub const TAILSCALE_CLI: &[&str] = &["tailscale", r"C:\Program Files\Tailscale\tailscale.exe"];

/// Cisco's OpenH264 build for this PC; Cisco publishes no Windows build for ARM.
#[cfg(target_arch = "x86_64")]
pub const OPENH264: Option<Build> = Some(Build {
    file_name: "openh264-2.7.0-win64.dll",
    source_url: "https://ciscobinary.openh264.org/openh264-2.7.0-win64.dll.bz2",
    sha256_hex: "0ef5e7f3b38753b15c13afa0418d4d7805fa228e6adfd3e425bbf758cff1c288",
});
#[cfg(not(target_arch = "x86_64"))]
pub const OPENH264: Option<Build> = None;

/// Windows always sends ten keepalive probes and has no setting for it.
pub fn keepalive_probes(keepalive: socket2::TcpKeepalive) -> socket2::TcpKeepalive {
    keepalive
}

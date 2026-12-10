// The OS steps shared code takes (platform::os), answered for an OS without its own folder under platform/: what
// works everywhere, and "not here" for the rest. platform/windows/os.rs has the same names; keep the two in step.

#[cfg(desktop)]
use std::collections::BTreeMap;
use std::path::Path;
use std::process::Command;

#[cfg(desktop)]
use tokio::sync::mpsc;

#[cfg(desktop)]
use crate::core::openh264_lib::Build;
#[cfg(desktop)]
use crate::core::plugins::gamepad::{Command as PadCommand, Rumble, Unavailable};
use crate::error::LinkError;

/// A desktop without its own platform folder: nothing beyond what the core does itself.
#[cfg(desktop)]
pub fn desktop_platform(_config_dir: &Path) -> crate::core::platform::Platform {
    Default::default()
}

/// Nothing to seal the identity key with: it stays in the data folder, protected by its permissions.
#[cfg(desktop)]
pub fn desktop_keys() -> std::sync::Arc<dyn crate::core::platform::KeyProtection> {
    std::sync::Arc::new(crate::core::platform::NoKeyProtection)
}

/// Nothing tells which control has focus here, so a viewer's keyboard stays under its own button.
pub fn watch_text_focus() -> Option<crate::core::platform::TextFocus> {
    None
}

/// Only absolute paths are served.
pub fn path_syntax(raw: &str) -> Result<(), LinkError> {
    if raw.contains('\0') || !raw.starts_with('/') {
        return Err("Access Denied: invalid path.".into());
    }
    Ok(())
}

/// HEIC, HEIF and AVIF need the OS's decoders.
pub fn system_thumbnail(_path: &Path, _max_side: u32) -> Result<image::DynamicImage, LinkError> {
    Err(LinkError::unsupported("HEIC and AVIF thumbnails are not decoded on this platform."))
}

/// Only a PC with the controller driver hosts controllers; phones are the controllers.
#[cfg(desktop)]
pub fn run_gamepads(_commands: std::sync::mpsc::Receiver<PadCommand>, _rumble: mpsc::UnboundedSender<Rumble>, ready: std::sync::mpsc::Sender<Result<(), Unavailable>>) {
    let _ = ready.send(Err(Unavailable::Other("no virtual controller driver on this platform".into())));
}

/// No file-manager shortcuts to keep in step.
#[cfg(desktop)]
pub async fn apply_send_to(_devices: &BTreeMap<String, String>) -> bool {
    true
}

/// No console windows to hide.
pub fn no_window(_command: &mut Command) {}

/// A whitelisted run command, through the shell.
#[cfg(desktop)]
pub fn shell_command(command: &str) -> Command {
    let mut cmd = Command::new("sh");
    cmd.args(["-c", command]);
    cmd
}

/// No display to keep awake from here.
pub fn keep_display_on(_wanted: bool) {}

/// Where the Tailscale CLI is, in the order tried.
#[cfg(desktop)]
pub const STARTER_COMMANDS: &[(&str, &str, &str)] = &[];

#[cfg(desktop)]
pub const HOSTS_GAMEPADS: bool = false;

#[cfg(desktop)]
pub fn show_fatal(message: &str) {
    eprintln!("{message}");
}

pub const TAILSCALE_CLI: &[&str] = &["tailscale", "/usr/bin/tailscale", "/usr/local/bin/tailscale", "/Applications/Tailscale.app/Contents/MacOS/Tailscale"];

/// No OpenH264 build to fetch.
#[cfg(desktop)]
pub const OPENH264: Option<Build> = None;

/// Three probes before a silent peer is dropped. (socket2 has no probe count on Windows, where this file is
/// built only for its tests.)
#[cfg(not(windows))]
pub fn keepalive_probes(keepalive: socket2::TcpKeepalive) -> socket2::TcpKeepalive {
    keepalive.with_retries(3)
}

#[cfg(test)]
mod tests {
    #[test]
    fn no_text_focus_is_reported() {
        assert!(super::watch_text_focus().is_none());
    }
}

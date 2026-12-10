// platform::os is the one place shared code reaches an OS step. The fallback (every OS without its own
// folder under platform/) answers "not here" plainly; it is checked on every OS, the Windows answers in
// fs_paths.rs and beside the Windows code.

use crate::core::platform::fallback;

#[test]
fn the_fallback_serves_only_absolute_paths() {
    assert!(fallback::path_syntax("/home/me/a.txt").is_ok());
    assert!(fallback::path_syntax("home/me").is_err(), "relative");
    assert!(fallback::path_syntax("/a\0b").is_err(), "NUL");
}

#[test]
fn the_fallback_has_no_os_extras() {
    assert!(fallback::system_thumbnail(std::path::Path::new("/a.heic"), 64).is_err());
    assert!(fallback::OPENH264.is_none(), "no H.264 component to fetch");
    assert_eq!(fallback::TAILSCALE_CLI[0], "tailscale");
}

#[test]
fn the_fallback_runs_commands_through_sh() {
    let command = fallback::shell_command("echo hi");
    assert_eq!(command.get_program(), "sh");
    assert_eq!(command.get_args().collect::<Vec<_>>(), ["-c", "echo hi"]);
}

#[test]
fn both_os_answers_refuse_a_relative_path() {
    assert!(crate::core::platform::os::path_syntax(r"relative\path").is_err());
}

#[tokio::test]
async fn the_fallback_hosts_no_controllers_and_keeps_no_shortcuts() {
    let (_commands_tx, commands) = std::sync::mpsc::channel();
    let (rumble, _rumble_rx) = tokio::sync::mpsc::unbounded_channel();
    let (ready_tx, ready) = std::sync::mpsc::channel();
    fallback::run_gamepads(commands, rumble, ready_tx);
    assert!(ready.recv().unwrap().is_err(), "says no at once instead of leaving the joystick waiting");
    assert!(fallback::apply_send_to(&Default::default()).await, "nothing to do counts as done, so it is not retried");
    let mut command = fallback::shell_command("true");
    fallback::no_window(&mut command);
    fallback::keep_display_on(true);
}

#[test]
fn a_desktop_without_its_own_folder_has_only_the_core() {
    let platform = fallback::desktop_platform(std::path::Path::new("/data"));
    assert!(!platform.drivers.camera.supported() && !platform.drivers.drive.supported());
    let keys = fallback::desktop_keys();
    assert_eq!(keys.seal(b"k".to_vec()).unwrap(), None, "the key stays as it is");
}

#[test]
fn the_fallback_starts_with_no_commands_and_reports_no_controller_host() {
    // notepad.exe is Windows' starter; elsewhere the list starts empty rather than naming a program that is not there.
    assert!(fallback::STARTER_COMMANDS.is_empty());
    const { assert!(!fallback::HOSTS_GAMEPADS, "no joystick host screen without a controller driver") };
    fallback::show_fatal("startup failed");
}

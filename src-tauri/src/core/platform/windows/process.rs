// Child processes on Windows: none of Link's helpers may flash a console window.

use std::os::windows::process::CommandExt;
use std::path::Path;
use std::process::Command;

pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Starts `command` without a console window.
pub fn no_window(command: &mut Command) {
    command.creation_flags(CREATE_NO_WINDOW);
}

/// A whitelisted run command: an existing program runs itself, an existing file opens with its app, anything else
/// goes to cmd.
pub fn shell_command(command: &str) -> Command {
    let bare = command.trim_matches('"');
    let path = Path::new(bare);
    if !path.exists() {
        let mut cmd = Command::new("cmd");
        cmd.args(["/C", command]);
        return cmd;
    }
    let is_program = matches!(path.extension().and_then(|e| e.to_str()).map(str::to_lowercase).as_deref(), Some("exe" | "bat" | "cmd"));
    if is_program {
        return Command::new(bare);
    }
    let mut cmd = Command::new("cmd");
    cmd.args(["/C", "start", "", bare]);
    cmd
}

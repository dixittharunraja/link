// Virtual Xbox 360 controllers through the ViGEmBus driver, for the joystick tool. The driver
// client is not thread-safe to share, so one dedicated thread owns it and everything else sends it
// commands. Rumble the games ask for comes back through a channel.

use std::time::Duration;
use tokio::sync::mpsc;

pub const MAX_PADS: usize = 4;

#[derive(Debug, Clone, PartialEq)]
pub enum Command {
    Plug(usize),
    Unplug(usize),
    /// `turbo` marks the held buttons that repeat on their own, `rate` presses a second (0: none).
    Report { slot: usize, lx: i32, ly: i32, rx: i32, ry: i32, lt: i32, rt: i32, buttons: i32, turbo: i32, rate: i32 },
}

/// Half of one turbo press-and-release cycle: down for this long, then up for this long.
pub fn turbo_half_period(rate: i32) -> Duration {
    Duration::from_millis(500 / rate.clamp(1, 30) as u64)
}

/// The buttons a pad reports `since` its turbo buttons were first held: they are down in the first
/// half of each cycle and up in the second, so the first press lands at once.
pub fn turbo_buttons(buttons: i32, turbo: i32, rate: i32, since: Duration) -> i32 {
    let repeating = buttons & turbo;
    if repeating == 0 || rate <= 0 {
        return buttons;
    }
    let half = turbo_half_period(rate).as_millis();
    if (since.as_millis() / half).is_multiple_of(2) { buttons } else { buttons & !repeating }
}

pub struct Rumble {
    pub slot: usize,
    pub large: u8,
    pub small: u8,
}

/// Why the driver could not be used.
#[derive(Debug, PartialEq, Eq)]
pub enum Unavailable {
    NotInstalled,
    Other(String),
}

pub struct Gamepads {
    commands: std::sync::mpsc::Sender<Command>,
}

impl Gamepads {
    /// Pads that hand every command to a test.
    #[cfg(test)]
    pub fn recording() -> (Self, std::sync::mpsc::Receiver<Command>) {
        let (commands, received) = std::sync::mpsc::channel();
        (Gamepads { commands }, received)
    }

    pub fn send(&self, command: Command) {
        let _ = self.commands.send(command);
    }
}

/// Connects to the driver and starts the thread that owns it.
pub async fn start(rumble: mpsc::UnboundedSender<Rumble>) -> Result<Gamepads, Unavailable> {
    let (commands_tx, commands_rx) = std::sync::mpsc::channel();
    let (ready_tx, ready_rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || crate::core::platform::os::run_gamepads(commands_rx, rumble, ready_tx));
    tokio::task::spawn_blocking(move || ready_rx.recv().unwrap_or(Err(Unavailable::Other("the driver thread ended".into()))))
        .await
        .unwrap_or(Err(Unavailable::Other("the driver thread ended".into())))?;
    Ok(Gamepads { commands: commands_tx })
}

// Virtual Xbox 360 controllers through the ViGEmBus driver (core/plugins/gamepad.rs owns the thread).

use crate::core::plugins::gamepad::{turbo_buttons, turbo_half_period, Command, Rumble, Unavailable, MAX_PADS};
use std::sync::mpsc::RecvTimeoutError;
use std::time::{Duration, Instant};
use tokio::sync::mpsc;
use vigem_client::{Client, Error, TargetId, XButtons, XGamepad, Xbox360Wired};

// The phone's button bits (see JoystickOverlay) against XInput's.
const BUTTONS: [(i32, u16); 14] = [
    (1 << 0, XButtons::UP),
    (1 << 1, XButtons::DOWN),
    (1 << 2, XButtons::LEFT),
    (1 << 3, XButtons::RIGHT),
    (1 << 4, XButtons::START),
    (1 << 5, XButtons::BACK),
    (1 << 6, XButtons::LB),
    (1 << 7, XButtons::RB),
    (1 << 8, XButtons::A),
    (1 << 9, XButtons::B),
    (1 << 10, XButtons::X),
    (1 << 11, XButtons::Y),
    (1 << 12, XButtons::LTHUMB),
    (1 << 13, XButtons::RTHUMB),
];

fn axis(value: i32) -> i16 {
    // -1000..1000 onto XInput's signed 16-bit range.
    (value.clamp(-1000, 1000) as f64 * 32.767).round() as i16
}

fn gamepad(rx: [i32; 4], lt: i32, rt: i32, buttons: i32) -> XGamepad {
    XGamepad {
        buttons: XButtons { raw: BUTTONS.iter().filter(|(bit, _)| buttons & bit != 0).fold(0, |raw, (_, flag)| raw | flag) },
        left_trigger: lt.clamp(0, 255) as u8,
        right_trigger: rt.clamp(0, 255) as u8,
        thumb_lx: axis(rx[0]),
        thumb_ly: axis(rx[1]),
        thumb_rx: axis(rx[2]),
        thumb_ry: axis(rx[3]),
    }
}

/// A pad's last report, kept while it has turbo buttons held.
#[derive(Clone, Copy)]
struct Turbo {
    axes: [i32; 4],
    lt: i32,
    rt: i32,
    buttons: i32,
    turbo: i32,
    rate: i32,
}

/// How long until the next press or release, `elapsed` into a turbo hold.
fn until_edge(rate: i32, elapsed: Duration) -> Duration {
    let half = turbo_half_period(rate).as_millis();
    Duration::from_millis((half - elapsed.as_millis() % half) as u64)
}

fn plug(client: &Client, slot: usize, rumble: &mpsc::UnboundedSender<Rumble>) -> Result<Xbox360Wired<Client>, Error> {
    let mut pad = Xbox360Wired::new(client.try_clone()?, TargetId::XBOX360_WIRED);
    pad.plugin()?;
    pad.wait_ready()?;
    let rumble = rumble.clone();
    pad.request_notification()?.spawn_thread(move |_, data| {
        let _ = rumble.send(Rumble { slot, large: data.large_motor, small: data.small_motor });
    });
    Ok(pad)
}

pub fn run(commands: std::sync::mpsc::Receiver<Command>, rumble: mpsc::UnboundedSender<Rumble>, ready: std::sync::mpsc::Sender<Result<(), Unavailable>>) {
    let client = match Client::connect() {
        Ok(client) => client,
        Err(Error::BusNotFound) => {
            let _ = ready.send(Err(Unavailable::NotInstalled));
            return;
        }
        Err(e) => {
            let _ = ready.send(Err(Unavailable::Other(e.to_string())));
            return;
        }
    };
    let _ = ready.send(Ok(()));

    let mut pads: [Option<Xbox360Wired<Client>>; MAX_PADS] = [None, None, None, None];
    // Each pad's last report while one of its turbo buttons is held, and since when, so this thread can
    // press and release them between reports. With none held it just waits for the next command.
    let mut repeating: [Option<(Turbo, Instant)>; MAX_PADS] = [None; MAX_PADS];
    loop {
        let next_edge = repeating.iter().flatten().map(|(t, since)| until_edge(t.rate, since.elapsed())).min();
        let command = match next_edge {
            Some(wait) => match commands.recv_timeout(wait) {
                Ok(command) => Some(command),
                Err(RecvTimeoutError::Timeout) => None,
                Err(RecvTimeoutError::Disconnected) => break,
            },
            None => match commands.recv() {
                Ok(command) => Some(command),
                Err(_) => break,
            },
        };
        match command {
            Some(Command::Plug(slot)) if slot < MAX_PADS && pads[slot].is_none() => match plug(&client, slot, &rumble) {
                Ok(pad) => pads[slot] = Some(pad),
                Err(e) => log::warn!("Could not plug in virtual pad {}: {}", slot, e),
            },
            Some(Command::Unplug(slot)) if slot < MAX_PADS => {
                repeating[slot] = None;
                if let Some(mut pad) = pads[slot].take() {
                    let _ = pad.unplug();
                }
            }
            Some(Command::Report { slot, lx, ly, rx, ry, lt, rt, buttons, turbo, rate }) if slot < MAX_PADS => {
                let report = Turbo { axes: [lx, ly, rx, ry], lt, rt, buttons, turbo, rate };
                repeating[slot] = if buttons & turbo != 0 && rate > 0 {
                    // A turbo press already under way keeps its rhythm; a new one starts down.
                    Some((report, repeating[slot].map_or_else(Instant::now, |(_, since)| since)))
                } else {
                    None
                };
                let since = repeating[slot].map_or(Duration::ZERO, |(_, since)| since.elapsed());
                if let Some(pad) = pads[slot].as_mut() {
                    let _ = pad.update(&gamepad(report.axes, lt, rt, turbo_buttons(buttons, turbo, rate, since)));
                }
            }
            Some(_) => {}
            // A turbo edge: press or release the repeating buttons of every pad that has some held.
            None => {
                for (slot, held) in repeating.iter().enumerate() {
                    if let (Some((t, since)), Some(pad)) = (held, pads[slot].as_mut()) {
                        let _ = pad.update(&gamepad(t.axes, t.lt, t.rt, turbo_buttons(t.buttons, t.turbo, t.rate, since.elapsed())));
                    }
                }
            }
        }
    }
    // Every sender is gone: take the pads off the bus.
    for mut pad in pads.into_iter().flatten() {
        let _ = pad.unplug();
    }
}

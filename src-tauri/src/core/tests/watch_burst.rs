// The media and volume watchers read the OS state once per burst of events, not once per event.

use std::sync::mpsc;
use std::time::{Duration, Instant};

use crate::core::platform::windows::next_burst;

const QUIET: Duration = Duration::from_millis(50);
const MAX_WAIT: Duration = Duration::from_millis(250);
fn is_stop(m: &i32) -> bool {
    *m < 0
}

#[test]
fn a_burst_is_handed_over_once_it_goes_quiet() {
    let (tx, rx) = mpsc::channel();
    for n in 0..3 {
        tx.send(n).unwrap();
    }
    assert_eq!(next_burst(&rx, QUIET, MAX_WAIT, is_stop), Some(vec![0, 1, 2]));
}

#[test]
fn events_that_never_stop_are_cut_at_max_wait() {
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        for n in 0..100 {
            if tx.send(n).is_err() {
                return;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    });
    let started = Instant::now();
    let burst = next_burst(&rx, QUIET, MAX_WAIT, is_stop).unwrap();
    assert!(started.elapsed() < MAX_WAIT * 2, "waited {:?}", started.elapsed());
    assert!(burst.len() > 3 && burst.len() < 100);
}

#[test]
fn a_stop_or_a_gone_sender_ends_the_watcher() {
    let (tx, rx) = mpsc::channel();
    tx.send(1).unwrap();
    tx.send(-1).unwrap();
    assert_eq!(next_burst(&rx, QUIET, MAX_WAIT, is_stop), None);
    drop(tx);
    assert_eq!(next_burst(&rx, QUIET, MAX_WAIT, is_stop), None);
}

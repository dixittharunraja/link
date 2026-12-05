// Regression tests for the guest that went back to the connect screen while audio kept playing: a join still
// dialling when it was replaced or left used to connect later and play on a connection nothing tracked.

use crate::core::audio_sink::{AudioSink, Service};

#[test]
fn a_join_stays_current_until_something_supersedes_it() {
    let audio = AudioSink::default();
    let join = audio.begin_join(Service::Sink);
    assert!(audio.join_is_current(Service::Sink, join));
}

#[test]
fn a_newer_join_supersedes_one_still_dialling() {
    let audio = AudioSink::default();
    let first = audio.begin_join(Service::Sink);
    let second = audio.begin_join(Service::Sink);
    assert!(!audio.join_is_current(Service::Sink, first), "the first dial must not play when it finally connects");
    assert!(audio.join_is_current(Service::Sink, second));
}

#[test]
fn leaving_supersedes_a_join_still_dialling() {
    let audio = AudioSink::default();
    let join = audio.begin_join(Service::Mic);
    audio.cancel_joins(Service::Mic);
    assert!(!audio.join_is_current(Service::Mic, join));
}

#[test]
fn the_sink_and_the_mic_are_tracked_separately() {
    let audio = AudioSink::default();
    let sink = audio.begin_join(Service::Sink);
    audio.cancel_joins(Service::Mic);
    let _mic = audio.begin_join(Service::Mic);
    assert!(audio.join_is_current(Service::Sink, sink), "leaving Remote Mic does not end an Audio Relay join");
}

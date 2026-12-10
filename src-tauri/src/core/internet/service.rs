// The features a tunnel can carry besides the control connection. The other end opens only these: a
// channel's label names a service, never a port, so a device cannot be made to connect anywhere else.

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Service {
    Files,
    AudioSink,
    AudioSinkUdp,
    RemoteMic,
    RemoteMicUdp,
    Joystick,
    InputRelay,
    InputGuest,
    Portal,
}

impl Service {
    pub const ALL: [Service; 9] = [
        Service::Files,
        Service::AudioSink,
        Service::AudioSinkUdp,
        Service::RemoteMic,
        Service::RemoteMicUdp,
        Service::Joystick,
        Service::InputRelay,
        Service::InputGuest,
        Service::Portal,
    ];

    /// Where the service listens on its own device.
    pub fn port(self) -> u16 {
        use crate::core::audio_sink::{AUDIO_SINK_PORT, REMOTE_MIC_PORT};
        match self {
            Service::Files => crate::core::fs_client::FS_PORT,
            Service::AudioSink => AUDIO_SINK_PORT,
            Service::AudioSinkUdp => AUDIO_SINK_PORT + 1,
            Service::RemoteMic => REMOTE_MIC_PORT,
            Service::RemoteMicUdp => REMOTE_MIC_PORT + 1,
            Service::Joystick => crate::core::joystick_client::JOYSTICK_PORT,
            Service::InputRelay => crate::core::input_relay::INPUT_RELAY_PORT,
            Service::InputGuest => crate::core::input_guest::INPUT_GUEST_PORT,
            Service::Portal => crate::core::portal::PORTAL_PORT,
        }
    }

    /// UDP services share the tunnel's one unordered channel; the rest get a reliable channel per connection.
    pub fn is_datagram(self) -> bool {
        matches!(self, Service::AudioSinkUdp | Service::RemoteMicUdp | Service::InputRelay)
    }

    /// The label of a stream channel for this service.
    pub fn label(self) -> &'static str {
        match self {
            Service::Files => "s:files",
            Service::AudioSink => "s:audio-sink",
            Service::AudioSinkUdp => "d:audio-sink",
            Service::RemoteMic => "s:remote-mic",
            Service::RemoteMicUdp => "d:remote-mic",
            Service::Joystick => "s:joystick",
            Service::InputRelay => "d:input",
            Service::InputGuest => "s:input-guest",
            Service::Portal => "s:portal",
        }
    }

    /// The service a channel label asks for; None for any other label.
    pub fn from_label(label: &str) -> Option<Service> {
        Service::ALL.into_iter().find(|s| s.label() == label)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_service_round_trips_and_nothing_else_is_accepted() {
        for service in Service::ALL {
            assert_eq!(Service::from_label(service.label()), Some(service));
            assert_eq!(service.is_datagram(), service.label().starts_with("d:"));
        }
        assert_eq!(Service::from_label("s:22"), None);
        assert_eq!(Service::from_label("link"), None);
    }
}

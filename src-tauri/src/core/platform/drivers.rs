// The PC drivers a desktop may have (the virtual webcam, extra monitors, the phone as a drive), and their
// "unsupported" defaults. A phone has none of them; the webcam, fed only by the PC's camera receiver, is not
// even built there.

/// A virtual webcam other programs can pick (a PC). Pictures come from core::camera_rx.
#[cfg(desktop)]
pub trait VirtualCamera: Send + Sync {
    /// Whether this platform has a virtual webcam at all (whether it is installed is in `status`).
    fn supported(&self) -> bool;
    /// `{ supported, available, registered, active, connected, width, height, cameraName }`.
    fn status(&self) -> serde_json::Value;
    /// Installs the camera if needed (may ask for administrator rights, so off the runtime), then opens it.
    fn start(&self) -> Result<serde_json::Value, crate::error::LinkError>;
    /// Opens the camera only if it is already installed; never prompts.
    fn open(&self) -> Result<serde_json::Value, crate::error::LinkError>;
    /// Whether another program has the camera open. Cheap enough to poll.
    fn connected(&self) -> bool;
    fn stop(&self);
    /// One picture as tightly packed 24-bit BGR, camera_rx::WIDTH x HEIGHT, top row first.
    fn send_bgr(&self, bgr: &[u8]) -> Result<(), crate::error::LinkError>;
}

/// Extra monitors a phone can show (Second Screen on a PC).
pub trait VirtualDisplay: Send + Sync {
    /// Switches one more monitor on for as long as the returned lease lives. Blocking.
    fn acquire(&self) -> Result<Box<dyn std::any::Any + Send>, crate::error::LinkError>;
    /// Puts every monitor side by side, rather than duplicated. Blocking.
    fn extend_desktop(&self);
}

/// What DriveMount::mount returns: the mounted drive, unmounted when dropped.
pub type Mounting<'a> = std::pin::Pin<Box<dyn std::future::Future<Output = Result<Box<dyn std::any::Any + Send>, crate::error::LinkError>> + Send + 'a>>;

/// A phone's storage as a drive in the PC's file manager, served by core::mount's loopback API.
pub trait DriveMount: Send + Sync {
    /// Whether this platform can mount a phone as a drive at all (whether the driver is installed is `ready`).
    #[cfg(desktop)]
    fn supported(&self) -> bool;
    /// Whether mounting can work here (the driver is installed); checked before the phone is asked anything.
    fn ready(&self) -> Result<(), crate::error::LinkError>;
    /// Whether this machine already uses a drive letter ("X:").
    fn letter_taken(&self, letter: &str) -> bool;
    /// Starts the driver for `letter` against the loopback API on `api_port`, which wants `token`.
    fn mount<'a>(&'a self, letter: &'a str, label: &'a str, api_port: u16, token: &'a str) -> Mounting<'a>;
}

/// The PC drivers a platform may have; the defaults answer unsupported.
#[derive(Clone)]
pub struct Drivers {
    #[cfg(desktop)]
    pub camera: std::sync::Arc<dyn VirtualCamera>,
    pub display: std::sync::Arc<dyn VirtualDisplay>,
    pub drive: std::sync::Arc<dyn DriveMount>,
}

impl Default for Drivers {
    fn default() -> Self {
        Self {
            #[cfg(desktop)]
            camera: std::sync::Arc::new(NoDrivers),
            display: std::sync::Arc::new(NoDrivers),
            drive: std::sync::Arc::new(NoDrivers),
        }
    }
}

/// A platform without the PC drivers.
pub struct NoDrivers;

#[cfg(desktop)]
impl VirtualCamera for NoDrivers {
    fn supported(&self) -> bool {
        false
    }
    fn status(&self) -> serde_json::Value {
        use crate::core::camera_rx::{HEIGHT, WIDTH};
        serde_json::json!({ "supported": false, "available": false, "registered": false, "active": false, "connected": false, "width": WIDTH, "height": HEIGHT, "cameraName": "" })
    }
    fn start(&self) -> Result<serde_json::Value, crate::error::LinkError> {
        Err(crate::error::LinkError::unsupported("The virtual webcam is not available on this device."))
    }
    fn open(&self) -> Result<serde_json::Value, crate::error::LinkError> {
        self.start()
    }
    fn connected(&self) -> bool {
        false
    }
    fn stop(&self) {}
    fn send_bgr(&self, _bgr: &[u8]) -> Result<(), crate::error::LinkError> {
        self.start().map(|_| ())
    }
}

impl VirtualDisplay for NoDrivers {
    fn acquire(&self) -> Result<Box<dyn std::any::Any + Send>, crate::error::LinkError> {
        Err(crate::error::LinkError::unsupported("The virtual display is not available on this device."))
    }
    fn extend_desktop(&self) {}
}

impl DriveMount for NoDrivers {
    #[cfg(desktop)]
    fn supported(&self) -> bool {
        false
    }
    fn ready(&self) -> Result<(), crate::error::LinkError> {
        Err(crate::error::LinkError::unsupported("Mounting a drive is not available on this device."))
    }
    fn letter_taken(&self, _letter: &str) -> bool {
        false
    }
    fn mount<'a>(&'a self, _letter: &'a str, _label: &'a str, _api_port: u16, _token: &'a str) -> Mounting<'a> {
        Box::pin(async { Err(crate::error::LinkError::unsupported("Mounting a drive is not available on this device.")) })
    }
}

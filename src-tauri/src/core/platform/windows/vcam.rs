// Virtual webcam: frames from a paired phone's camera are handed to a virtual camera that other
// programs can select as "Link Virtual Camera" in Zoom, Chrome, Teams, WhatsApp, OBS and so on.
//
// Two implementations, because Windows has two camera systems:
//   * Media Foundation (vendor/link-vcam, Link's own, Windows 11 and newer). Seen by Store apps such
//     as WhatsApp and the Camera app, and also by browsers and other DirectShow apps. Preferred.
//   * DirectShow (vendor/softcam, MIT). The only choice on Windows 10. On Windows 11 it would show up
//     next to the Media Foundation camera under the same name, so it is not registered there.
//
// Either filter DLL has to be registered with Windows once (needs administrator rights). The installer
// does that; when the app runs unpacked, `register` does it on first use behind a UAC prompt.
//
// The phone's picture arrives already decoded from core::camera_rx as BGR, camera_rx::WIDTH x HEIGHT: the
// camera's size is fixed when it is created. The Windows 11 camera (native/link-vcam, kWidth/kHeight in
// common.h) must be built for the same size: it refuses frames of any other.
//
// Each backend only loads its DLL and wraps its calls (`Camera`); which one runs, registering it and the open
// camera's lifetime are handled once, here.

use std::path::PathBuf;
use std::sync::Mutex;

use serde_json::{json, Value};

use crate::core::camera_rx::{HEIGHT, WIDTH};
use crate::error::LinkError;

/// The name other programs list the camera under. It is compiled into vendor/softcam/softcam.dll, so
/// changing it means rebuilding that DLL too.
pub const CAMERA_NAME: &str = "Link Virtual Camera";

/// An open virtual camera. Dropping it closes the camera and then unloads its DLL.
trait Camera: Send {
    /// Whether another program has the camera open.
    fn connected(&self) -> bool;
    /// Hands over one WIDTH x HEIGHT 24-bit BGR picture, top row first (the caller checked its size).
    fn send(&self, bgr: &[u8]) -> Result<(), LinkError>;
}

/// The open camera, whichever backend opened it.
static CAMERA: Mutex<Option<Box<dyn Camera>>> = Mutex::new(None);

/// Helpers both backends use: reading registrations and running a command with administrator rights.
mod win {
    use std::path::Path;
    use std::process::Command;

    /// The default value of a registry key (the path Windows has registered for a COM class), if any.
    pub fn registered_path(key: &str) -> Option<String> {
        let out = reg(&["query", key, "/ve"])?;
        String::from_utf8_lossy(&out)
            .lines()
            .find(|l| l.contains("REG_SZ"))
            .and_then(|l| l.split("REG_SZ").nth(1))
            .map(|p| p.trim().to_string())
    }

    /// Runs `reg` without a console window; its output when it succeeded.
    pub fn reg(args: &[&str]) -> Option<Vec<u8>> {
        let mut command = Command::new("reg");
        command.args(args);
        super::super::process::no_window(&mut command);
        let out = command.output().ok()?;
        out.status.success().then_some(out.stdout)
    }

    pub fn same_path(a: &str, b: &Path) -> bool {
        let norm = |s: &str| s.trim_start_matches(r"\\?\").replace('/', "\\").to_lowercase();
        norm(a) == norm(&b.display().to_string())
    }

    /// A path as the command line wants it: no \\?\ prefix, safe inside single quotes.
    pub fn plain_path(p: &Path) -> String {
        p.display().to_string().trim_start_matches(r"\\?\").replace('\'', "''")
    }

    /// Runs a PowerShell snippet with administrator rights, behind a UAC prompt, and waits for it.
    pub fn run_elevated(inner: &str) -> Result<(), crate::error::LinkError> {
        // The elevated shell gets its script as an encoded command, which avoids every quoting problem.
        let utf16: Vec<u8> = inner.encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
        let encoded = base64::Engine::encode(&base64::engine::general_purpose::STANDARD, utf16);
        let script = format!("Start-Process -FilePath powershell.exe -ArgumentList '-NoProfile','-EncodedCommand','{}' -Verb RunAs -Wait", encoded);
        let mut command = Command::new("powershell");
        command.args(["-NoProfile", "-NonInteractive", "-Command", &script]);
        super::super::process::no_window(&mut command);
        let status = command.status().map_err(|e| format!("Could not start the registration: {}", e))?;
        if status.success() {
            Ok(())
        } else {
            Err("The virtual camera was not installed. Windows needs administrator permission to add it.".into())
        }
    }

    /// Whether this is Windows 11 or newer (build 22000), which has the Media Foundation virtual camera API.
    pub fn has_media_foundation_cameras() -> bool {
        let Some(out) = reg(&["query", r"HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion", "/v", "CurrentBuildNumber"]) else {
            return false;
        };
        String::from_utf8_lossy(&out)
            .lines()
            .find(|l| l.contains("CurrentBuildNumber"))
            .and_then(|l| l.split_whitespace().last())
            .and_then(|n| n.parse::<u32>().ok())
            .is_some_and(|build| build >= 22000)
    }
}

/// The DirectShow camera (vendor/softcam, Windows 10).
mod directshow {
    use std::ffi::c_void;
    use std::path::Path;

    use super::{win, HEIGHT, WIDTH};
    use crate::error::LinkError;

    const FRAMERATE: f32 = 30.0;
    // INSTANCE_KEY is where Windows lists video input devices, one subkey per camera name.
    // CLSID_KEY holds the registered path of the filter (CLSID from softcam.cpp).
    const INSTANCE_KEY: &str = r"HKCR\CLSID\{860BB310-5D01-11D0-BD3B-00A0C911CE86}\Instance";
    const CLSID_KEY: &str = r"HKCR\CLSID\{AEF3B972-5FA5-4647-9571-358EB472BC9E}\InprocServer32";

    type CreateFn = unsafe extern "C" fn(i32, i32, f32) -> *mut c_void;
    type DeleteFn = unsafe extern "C" fn(*mut c_void);
    type SendFn = unsafe extern "C" fn(*mut c_void, *const c_void);
    type ConnectedFn = unsafe extern "C" fn(*mut c_void) -> bool;

    struct Camera {
        handle: *mut c_void,
        delete: DeleteFn,
        send: SendFn,
        connected: ConnectedFn,
        // Declared last so the DLL stays loaded until the camera has been deleted in Drop.
        _lib: libloading::Library,
    }

    // SAFETY: the handle is only ever used while the CAMERA mutex is held.
    unsafe impl Send for Camera {}

    impl Drop for Camera {
        fn drop(&mut self) {
            // SAFETY: `handle` came from scCreateCamera and is deleted exactly once, here.
            unsafe { (self.delete)(self.handle) };
        }
    }

    impl super::Camera for Camera {
        fn connected(&self) -> bool {
            // SAFETY: the function pointer was resolved from the loaded library, which stays loaded for as long as this
            // camera holds it, and handle is the one that library returned.
            unsafe { (self.connected)(self.handle) }
        }

        fn send(&self, bgr: &[u8]) -> Result<(), LinkError> {
            // SAFETY: `bgr` holds at least WIDTH * HEIGHT * 3 bytes, which is what the camera was created for. The
            // filter paces frames, so this blocks briefly.
            unsafe { (self.send)(self.handle, bgr.as_ptr() as *const c_void) };
            Ok(())
        }
    }

    /// On Windows 11 the DirectShow camera is removed when the Media Foundation one is registered (mf::register_command).
    pub fn unregister_command(dll: &Path) -> String {
        format!("& regsvr32.exe /u /s '{}'", win::plain_path(dll))
    }

    pub fn is_registered(dll: &Path) -> bool {
        // Windows lists the camera under CAMERA_NAME (entries are keyed by name).
        let named = win::reg(&["query", &format!(r"{}\{}", INSTANCE_KEY, super::CAMERA_NAME)]).is_some();
        named && win::registered_path(CLSID_KEY).is_some_and(|p| win::same_path(&p, dll))
    }

    pub fn register_command(dll: &Path) -> String {
        format!("& regsvr32.exe /s '{}'", win::plain_path(dll))
    }

    pub fn open(dll: &Path) -> Result<Box<dyn super::Camera>, LinkError> {
        // SAFETY: loading the bundled filter DLL and resolving its documented C entry points.
        unsafe {
            let lib = libloading::Library::new(dll).map_err(|e| format!("Could not load the virtual camera: {}", e))?;
            let create: CreateFn = *lib.get::<CreateFn>(b"scCreateCamera\0").map_err(LinkError::other)?;
            let delete: DeleteFn = *lib.get::<DeleteFn>(b"scDeleteCamera\0").map_err(LinkError::other)?;
            let send: SendFn = *lib.get::<SendFn>(b"scSendFrame\0").map_err(LinkError::other)?;
            let connected: ConnectedFn = *lib.get::<ConnectedFn>(b"scIsConnected\0").map_err(LinkError::other)?;
            let handle = create(WIDTH as i32, HEIGHT as i32, FRAMERATE);
            if handle.is_null() {
                return Err("The virtual camera is already in use by another program.".into());
            }
            Ok(Box::new(Camera { handle, delete, send, connected, _lib: lib }))
        }
    }
}

/// The Media Foundation virtual camera (vendor/link-vcam, Windows 11 and newer).
mod mf {
    use std::path::Path;

    use super::{win, HEIGHT, WIDTH};
    use crate::error::LinkError;

    // CLSID of the media source, from native/link-vcam/src/common.h.
    const CLSID_KEY: &str = r"HKCR\CLSID\{B4F5E2A1-6C3D-4E89-A17B-5D2C9E8F1A30}\InprocServer32";

    type StartFn = unsafe extern "C" fn() -> i32;
    type StopFn = unsafe extern "C" fn();
    type ConnectedFn = unsafe extern "C" fn() -> i32;
    type SendFn = unsafe extern "C" fn(*const u8, i32, i32) -> i32;

    struct Camera {
        stop: StopFn,
        connected: ConnectedFn,
        send: SendFn,
        // Declared last so the DLL stays loaded until the camera has been stopped in Drop.
        _lib: libloading::Library,
    }

    impl Drop for Camera {
        fn drop(&mut self) {
            // SAFETY: lvcStop is safe to call once the camera was started, and stops it.
            unsafe { (self.stop)() };
        }
    }

    impl super::Camera for Camera {
        fn connected(&self) -> bool {
            // SAFETY: the function pointer stays valid while this camera holds the library.
            unsafe { (self.connected)() != 0 }
        }

        /// Skipped while nothing is looking at the camera.
        fn send(&self, bgr: &[u8]) -> Result<(), LinkError> {
            if !self.connected() {
                return Ok(());
            }
            // SAFETY: `bgr` holds at least WIDTH * HEIGHT * 3 bytes, which is what the camera expects.
            let hr = unsafe { (self.send)(bgr.as_ptr(), WIDTH as i32, HEIGHT as i32) };
            if hr < 0 {
                return Err(format!("The virtual camera refused a frame (0x{:08X}).", hr as u32).into());
            }
            Ok(())
        }
    }

    pub fn is_registered(dll: &Path) -> bool {
        win::registered_path(CLSID_KEY).is_some_and(|p| win::same_path(&p, dll))
    }

    /// Registers the camera component for every user and, since Windows 11 would list the old DirectShow camera
    /// next to it under the same name, removes that one.
    pub fn register_command(dll: &Path, directshow: Option<&Path>) -> String {
        let mut inner = format!("& regsvr32.exe /s '{}'", win::plain_path(dll));
        if let Some(old) = directshow {
            inner.push_str(&format!("; {}", super::directshow::unregister_command(old)));
        }
        inner
    }

    pub fn open(dll: &Path) -> Result<Box<dyn super::Camera>, LinkError> {
        // SAFETY: loading Link's own camera DLL and resolving its documented C entry points.
        unsafe {
            let lib = libloading::Library::new(dll).map_err(|e| format!("Could not load the virtual camera: {}", e))?;
            let start: StartFn = *lib.get::<StartFn>(b"lvcStart\0").map_err(LinkError::other)?;
            let stop: StopFn = *lib.get::<StopFn>(b"lvcStop\0").map_err(LinkError::other)?;
            let connected: ConnectedFn = *lib.get::<ConnectedFn>(b"lvcIsConnected\0").map_err(LinkError::other)?;
            let send: SendFn = *lib.get::<SendFn>(b"lvcSendFrameBgr\0").map_err(LinkError::other)?;
            let hr = start();
            if hr < 0 {
                let code = hr as u32;
                return Err(match code {
                    // Also what a second copy of Link gets: the first one owns the frame pipe.
                    0x8007_0005 => "The virtual camera could not start. Another copy of Link may already be running it, or Windows' camera service cannot read Link's install folder.".to_string(),
                    _ => format!("The virtual camera could not start (error 0x{:08X}).", code),
                }
                .into());
            }
            Ok(Box::new(Camera { stop, connected, send, _lib: lib }))
        }
    }
}

fn find_in_vendor(folder: &str, file: &str) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(resources) = crate::core::events::resource_dir() {
        candidates.push(resources.join("vendor").join(folder).join(file));
    }
    // Development: run from the source tree. Never in a release build: the DLL found here is registered with
    // administrator rights, and the build machine's source path may be creatable by any user elsewhere.
    #[cfg(debug_assertions)]
    candidates.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("vendor").join(folder).join(file));
    candidates.into_iter().find(|p| p.exists()).and_then(|p| p.canonicalize().ok())
}

/// The DirectShow camera DLL (Windows 10). On Windows 11 it is only looked up to remove a
/// registration left from before the machine was upgraded.
fn find_directshow_dll() -> Option<PathBuf> {
    find_in_vendor("softcam", "softcam.dll")
}

/// Which camera this machine uses: the Media Foundation one on Windows 11, the DirectShow one before.
enum Backend {
    MediaFoundation(PathBuf),
    DirectShow(PathBuf),
}

impl Backend {
    fn find() -> Option<Backend> {
        if win::has_media_foundation_cameras() {
            return find_in_vendor("link-vcam", "link-vcam-mf.dll").map(Backend::MediaFoundation);
        }
        find_directshow_dll().map(Backend::DirectShow)
    }

    fn name(&self) -> String {
        match self {
            Backend::MediaFoundation(_) => format!("{} (Windows Virtual Camera)", CAMERA_NAME),
            Backend::DirectShow(_) => CAMERA_NAME.to_string(),
        }
    }

    fn is_registered(&self) -> bool {
        match self {
            Backend::MediaFoundation(dll) => mf::is_registered(dll),
            Backend::DirectShow(dll) => directshow::is_registered(dll),
        }
    }

    /// Registers the filter for every user, behind one UAC prompt.
    fn register(&self) -> Result<(), LinkError> {
        let command = match self {
            Backend::MediaFoundation(dll) => mf::register_command(dll, find_directshow_dll().as_deref()),
            Backend::DirectShow(dll) => directshow::register_command(dll),
        };
        win::run_elevated(&command)?;
        if !self.is_registered() {
            return Err("The virtual camera was not installed. Windows needs administrator permission to add it.".into());
        }
        Ok(())
    }

    /// Opens the camera, unless one is open already.
    fn open(&self) -> Result<(), LinkError> {
        let mut slot = CAMERA.lock().map_err(|_| "virtual camera state is poisoned".to_string())?;
        if slot.is_none() {
            *slot = Some(match self {
                Backend::MediaFoundation(dll) => mf::open(dll)?,
                Backend::DirectShow(dll) => directshow::open(dll)?,
            });
        }
        Ok(())
    }
}

fn find_backend() -> Result<Backend, LinkError> {
    Backend::find().ok_or_else(|| "The virtual camera component is missing from this install.".into())
}

fn is_active() -> bool {
    CAMERA.lock().map(|s| s.is_some()).unwrap_or(false)
}

fn status() -> Value {
    let backend = Backend::find();
    json!({
        "supported": true,
        "available": backend.is_some(),
        "registered": backend.as_ref().is_some_and(Backend::is_registered),
        "active": is_active(),
        "connected": connected(),
        "width": WIDTH,
        "height": HEIGHT,
        "cameraName": backend.as_ref().map_or_else(|| CAMERA_NAME.to_string(), Backend::name),
    })
}

/// True while another program (Zoom, Chrome, ...) has the virtual camera open. Cheap enough to poll.
fn connected() -> bool {
    CAMERA.lock().ok().and_then(|s| s.as_ref().map(|c| c.connected())).unwrap_or(false)
}

fn stop() {
    if let Ok(mut slot) = CAMERA.lock() {
        *slot = None;
    }
}

/// Sends a frame the caller drew (WIDTH x HEIGHT 24-bit BGR, top row first) to the open camera.
fn send_bgr(bgr: &[u8]) -> Result<(), LinkError> {
    if bgr.len() < (WIDTH * HEIGHT * 3) as usize {
        return Err("A camera frame of the wrong size was refused.".into());
    }
    let slot = CAMERA.lock().map_err(|_| "virtual camera state is poisoned".to_string())?;
    slot.as_ref().ok_or("The virtual camera is not running.")?.send(bgr)
}

/// The virtual webcam, for the core (platform::VirtualCamera).
pub struct WindowsCamera;

impl crate::core::platform::VirtualCamera for WindowsCamera {
    fn supported(&self) -> bool {
        true
    }

    fn status(&self) -> Value {
        status()
    }

    /// Makes the camera available to other programs: registers the filter if needed (one UAC prompt), then
    /// opens it.
    fn start(&self) -> Result<Value, LinkError> {
        let backend = find_backend()?;
        if !backend.is_registered() {
            backend.register()?;
        }
        backend.open()?;
        Ok(status())
    }

    /// Opens the camera only if it is already installed. Unlike `start` this never asks for administrator
    /// rights, so it is safe to call when the app launches.
    fn open(&self) -> Result<Value, LinkError> {
        let backend = find_backend()?;
        if !backend.is_registered() {
            return Err(LinkError::unsupported("The virtual camera is not installed yet."));
        }
        backend.open()?;
        Ok(status())
    }

    fn connected(&self) -> bool {
        connected()
    }

    fn stop(&self) {
        stop();
    }

    /// Sends one picture already drawn as tightly packed 24-bit BGR, WIDTH x HEIGHT, top row first. The camera
    /// reads it in place, so no copy or JPEG step sits in between.
    fn send_bgr(&self, bgr: &[u8]) -> Result<(), LinkError> {
        send_bgr(bgr)
    }
}

#[cfg(test)]
mod tests {
    use super::{win, Backend, HEIGHT, WIDTH};

    #[test]
    fn registered_paths_compare_without_case_slashes_or_the_verbatim_prefix() {
        let dll = std::path::Path::new(r"C:\Program Files\Link\vendor\link-vcam\link-vcam-mf.dll");
        assert!(win::same_path(r"c:/program files/link/vendor/link-vcam/LINK-VCAM-MF.DLL", dll));
        assert!(win::same_path(r"\\?\C:\Program Files\Link\vendor\link-vcam\link-vcam-mf.dll", dll));
        assert!(!win::same_path(r"C:\ProgramData\LinkVcam\link-vcam-mf.dll", dll));
    }

    #[test]
    fn paths_in_elevated_scripts_are_safe_inside_single_quotes() {
        let quoted = win::plain_path(std::path::Path::new(r"\\?\C:\Users\O'Neil\vcam.dll"));
        assert_eq!(quoted, r"C:\Users\O''Neil\vcam.dll");
    }

    #[test]
    fn opens_the_camera_and_sends_frames() {
        let dll = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../vendor/softcam/softcam.dll").canonicalize().unwrap();
        // The camera can be opened by one program at a time. When the installed Link (or anything else)
        // already has it, there is nothing to test here.
        if let Err(e) = Backend::DirectShow(dll).open() {
            assert!(e.message.contains("already in use"), "unexpected failure: {e}");
            eprintln!("skipped: {e}");
            return;
        }
        assert!(super::is_active());

        let frame = vec![30u8; (WIDTH * HEIGHT * 3) as usize];
        for _ in 0..5 {
            super::send_bgr(&frame).expect("a frame should be accepted");
        }
        assert!(super::send_bgr(&frame[..10]).is_err(), "a frame of the wrong size is refused");

        super::stop();
        assert!(!super::is_active());
        assert!(super::send_bgr(&frame).is_err(), "frames must be refused once the camera is closed");
    }
}

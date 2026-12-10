// Windows backends for the platform traits (platform/*.rs).

mod audio;
pub use audio::WindowsAudio;
mod video;
pub use video::WindowsVideo;
mod device;
pub use device::WindowsDevice;
/// One burst of a watcher's OS events: the first, then each that follows within `quiet` of the last, for at most
/// `max_wait` (anything later starts the next burst). None once the watcher should end: a stop message, or every
/// sender gone.
pub(crate) fn next_burst<M>(rx: &std::sync::mpsc::Receiver<M>, quiet: std::time::Duration, max_wait: std::time::Duration, is_stop: impl Fn(&M) -> bool) -> Option<Vec<M>> {
    use std::sync::mpsc::RecvTimeoutError;
    let mut burst = vec![rx.recv().ok()?];
    let started = std::time::Instant::now();
    loop {
        if burst.last().is_some_and(&is_stop) {
            return None;
        }
        let left = max_wait.saturating_sub(started.elapsed());
        if left.is_zero() {
            return Some(burst);
        }
        match rx.recv_timeout(quiet.min(left)) {
            Ok(message) => burst.push(message),
            Err(RecvTimeoutError::Timeout) => return Some(burst),
            Err(RecvTimeoutError::Disconnected) => return None,
        }
    }
}

pub mod display;
mod mount;
mod vcam;
pub(crate) mod cursor;
mod h264_encoder;
mod fs_paths;
mod gamepad;
mod input;
mod location;
pub mod os;
mod process;
mod screensaver;
mod sendto;
mod thumbnail;
pub(crate) mod media;
pub(crate) mod power;
mod presenter;
pub(crate) mod ring;
mod screen_capture;
mod sysevents;
mod text_focus;
pub(crate) mod volume;

/// The PC drivers Windows has: the virtual webcam, the Second Screen monitors and the phone drive.
pub fn drivers() -> super::Drivers {
    use std::sync::Arc;
    super::Drivers { camera: Arc::new(vcam::WindowsCamera), display: Arc::new(display::WindowsDisplay), drive: Arc::new(mount::WindowsDrive) }
}

use windows_sys::Win32::Foundation::LocalFree;
use windows_sys::Win32::Security::Cryptography::{CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB};

use super::{KeyError, KeyProtection};

/// DPAPI for the current user (CryptProtectData with an app-specific entropy): another account, an offline copy
/// of the disk or a backup of the folder does not yield the key.
pub struct Dpapi;

const ENTROPY: &[u8] = b"link.tls.key.v1";

fn blob(data: &[u8]) -> CRYPT_INTEGER_BLOB {
    CRYPT_INTEGER_BLOB { cbData: data.len() as u32, pbData: data.as_ptr() as *mut u8 }
}

fn take(out: CRYPT_INTEGER_BLOB) -> Vec<u8> {
    // SAFETY: on success the API returns a LocalAlloc'd buffer of cbData bytes, freed here once copied.
    let bytes = unsafe { std::slice::from_raw_parts(out.pbData, out.cbData as usize) }.to_vec();
    unsafe { LocalFree(out.pbData.cast()) };
    bytes
}

impl KeyProtection for Dpapi {
    fn seal(&self, plain: Vec<u8>) -> Result<Option<Vec<u8>>, KeyError> {
        let (input, entropy) = (blob(&plain), blob(ENTROPY));
        let mut out = CRYPT_INTEGER_BLOB { cbData: 0, pbData: std::ptr::null_mut() };
        // SAFETY: all blobs point at live buffers; `out` receives an allocation freed by `take`.
        let ok = unsafe { CryptProtectData(&input, std::ptr::null(), &entropy, std::ptr::null(), std::ptr::null(), CRYPTPROTECT_UI_FORBIDDEN, &mut out) } != 0;
        Ok(ok.then(|| take(out)))
    }

    // A blob DPAPI refuses is for another user or changed: it will not open later either.
    fn open(&self, sealed: Vec<u8>) -> Result<Option<Vec<u8>>, KeyError> {
        let (input, entropy) = (blob(&sealed), blob(ENTROPY));
        let mut out = CRYPT_INTEGER_BLOB { cbData: 0, pbData: std::ptr::null_mut() };
        // SAFETY: as in `seal`.
        let ok = unsafe { CryptUnprotectData(&input, std::ptr::null_mut(), &entropy, std::ptr::null(), std::ptr::null(), CRYPTPROTECT_UI_FORBIDDEN, &mut out) } != 0;
        Ok(ok.then(|| take(out)))
    }
}

/// The PC's storage: its fixed and removable drives. Thumbnails, provider documents and the media index are
/// the core's own on a PC (photos.rs), so those answers are "none".
pub struct WindowsStorage;

impl super::Storage for WindowsStorage {
    fn roots(&self) -> Vec<super::StorageRoot> {
        use windows_sys::Win32::Storage::FileSystem::{GetDiskFreeSpaceExW, GetDriveTypeW, GetLogicalDrives};
        const DRIVE_REMOVABLE: u32 = 2;
        const DRIVE_FIXED: u32 = 3;
        // SAFETY: GetLogicalDrives takes no arguments and touches no memory of ours.
        let mask = unsafe { GetLogicalDrives() };
        (0..26u8)
            .filter(|i| mask & (1 << i) != 0)
            .filter_map(|i| {
                let letter = (b'A' + i) as char;
                // A drive Link mounted for a phone is that phone's, not this PC's.
                if crate::core::fs_server::is_mounted_drive(letter) {
                    return None;
                }
                let root: Vec<u16> = format!("{}:\\", letter).encode_utf16().chain(std::iter::once(0)).collect();
                // SAFETY: root is a NUL-terminated UTF-16 string that outlives the call.
                let kind = unsafe { GetDriveTypeW(root.as_ptr()) };
                if kind != DRIVE_FIXED && kind != DRIVE_REMOVABLE {
                    return None;
                }
                let (mut free, mut total, mut total_free) = (0u64, 0u64, 0u64);
                // SAFETY: root is a NUL-terminated UTF-16 string and the three out pointers are valid, writable u64s for the call.
                unsafe { GetDiskFreeSpaceExW(root.as_ptr(), &mut free, &mut total, &mut total_free) };
                Some(super::StorageRoot { path: format!("{}:\\", letter), label: format!("{}:", letter), total_bytes: total, free_bytes: free })
            })
            .collect()
    }
    fn open_document(&self, _uri: String, _write: bool) -> Option<i32> {
        None
    }
    fn describe(&self, _uri: String) -> Option<super::DocumentInfo> {
        None
    }
    fn recent_photos(&self, _limit: u32, _before_ms: u64) -> Vec<String> {
        Vec::new()
    }
    fn thumbnail(&self, _path: String, _max_px: u32, _quality: u8) -> Option<Vec<u8>> {
        None
    }
    fn media_saved(&self, _path: String) {}
    fn allocatable_bytes(&self, path: String) -> Option<u64> {
        use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
        let dir: Vec<u16> = path.encode_utf16().chain(std::iter::once(0)).collect();
        let (mut free, mut total, mut total_free) = (0u64, 0u64, 0u64);
        // SAFETY: dir is a NUL-terminated UTF-16 string and the out pointers are valid, writable u64s for the call.
        let ok = unsafe { GetDiskFreeSpaceExW(dir.as_ptr(), &mut free, &mut total, &mut total_free) } != 0;
        ok.then_some(free)
    }
}

/// Asks the shell to open `target` with its registered handler. No command interpreter is involved, so nothing in
/// the target (an "&" in a file name, say) is ever read as a command.
pub fn shell_execute(target: &str) -> Result<(), crate::error::LinkError> {
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
    let wide = |s: &str| s.encode_utf16().chain(std::iter::once(0)).collect::<Vec<u16>>();
    let (verb, file) = (wide("open"), wide(target));
    // SAFETY: verb and file are NUL-terminated UTF-16 buffers that outlive the call; the other pointers are null, which ShellExecuteW accepts.
    let result = unsafe { ShellExecuteW(std::ptr::null_mut(), verb.as_ptr(), file.as_ptr(), std::ptr::null(), std::ptr::null(), SW_SHOWNORMAL) };
    // Values above 32 mean success; anything else is an error code.
    if result as usize > 32 { Ok(()) } else { Err(format!("Windows could not open it (error {})", result as usize).into()) }
}

/// The PC's shell: the registered handler opens files and links; notifications go to the tray app.
pub struct WindowsShell;

impl super::Shell for WindowsShell {
    fn open_with(&self, target: String, _mime: Option<String>) -> bool {
        shell_execute(&target).is_ok()
    }
    fn notify(&self, title: String, body: String, _open_path: Option<String>) {
        crate::core::events::notify(&title, &body);
    }
    fn hold_awake(&self, _held: bool) {}
}

/// Input, the presenter's dot and (no) vibration on a PC.
pub struct WindowsControls;

fn presenter() -> &'static presenter::Presenter {
    static PRESENTER: std::sync::OnceLock<presenter::Presenter> = std::sync::OnceLock::new();
    PRESENTER.get_or_init(Default::default)
}

impl super::Controls for WindowsControls {
    fn input(&self, event: crate::core::input_line::InputEvent) {
        input::apply(event);
    }
    fn screen_size(&self) -> Option<super::ScreenSize> {
        let (width, height) = input::screen_size();
        Some(super::ScreenSize { width, height })
    }
    fn presenter_move(&self, dx: f64, dy: f64) {
        presenter().move_dot(dx, dy);
    }
    fn presenter_stop(&self) {
        presenter().stop();
    }
    fn overlay_allowed(&self) -> bool {
        true
    }
    fn request_overlay(&self) {}
    fn vibrate(&self, _amplitude: u8, _duration_ms: u32) {}
}

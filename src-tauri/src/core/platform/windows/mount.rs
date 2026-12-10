// A phone's storage as a drive letter. The WinFsp driver (built from native/link-fs-driver into
// vendor/link-fs-driver) shows the drive in Explorer and turns every file operation into a call on the core's
// loopback API (core/mount.rs), which forwards it to the phone.

use std::path::PathBuf;
use std::time::Duration;

use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{Child, Command};

use crate::core::mount::{driver_args, token_handoff};
use crate::core::platform::DriveMount;
use crate::error::LinkError;

const DRIVER_EXE: &str = "link-fs-driver.exe";
const READY_MARKER: &str = "LINK_FS_DRIVER_READY";
const READY_TIMEOUT: Duration = Duration::from_secs(10);

/// The WinFsp drive, for the core (platform::DriveMount).
pub struct WindowsDrive;

/// A running driver; dropping it takes the drive away.
struct Mounted {
    letter: String,
    child: Child,
}

impl Drop for Mounted {
    fn drop(&mut self) {
        let _ = self.child.start_kill();
        hidden("net", &["use", &self.letter, "/delete", "/y"]);
        clear_drive_label(&self.letter);
    }
}

impl DriveMount for WindowsDrive {
    fn supported(&self) -> bool {
        true
    }

    fn ready(&self) -> Result<(), LinkError> {
        if !winfsp_installed() {
            return Err("WinFsp is not installed. Install it from the vendor/winfsp folder (or winfsp.dev) and try again.".into());
        }
        find_driver().map(|_| ()).ok_or_else(|| "link-fs-driver.exe was not found".into())
    }

    fn letter_taken(&self, letter: &str) -> bool {
        std::path::Path::new(&format!("{letter}\\")).exists()
    }

    fn mount<'a>(&'a self, letter: &'a str, label: &'a str, api_port: u16, token: &'a str) -> crate::core::platform::Mounting<'a> {
        Box::pin(async move {
            let driver = find_driver().ok_or("link-fs-driver.exe was not found")?;
            let child = spawn_driver(&driver, letter, label, api_port, token).await?;
            set_drive_label(letter, label);
            Ok(Box::new(Mounted { letter: letter.to_string(), child }) as Box<dyn std::any::Any + Send>)
        })
    }
}

fn hidden(program: &str, args: &[&str]) {
    use std::os::windows::process::CommandExt;
    let _ = std::process::Command::new(program).args(args).creation_flags(0x0800_0000).spawn();
}

/// Makes the driver die with the app. `kill_on_drop` never runs when the app is killed outright
/// (a stopped dev server, a crash), and an orphaned driver keeps its drive letter alive, so every
/// restart would then mount the same phone again on the next free letter.
fn tie_to_app_lifetime(child: &Child) {
    use std::ffi::c_void;
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    static JOB: std::sync::OnceLock<usize> = std::sync::OnceLock::new();
    // SAFETY: plain Win32 calls; the job handle is deliberately never closed, so it lives exactly
    // as long as this process and closing it (process exit) kills everything assigned to it.
    let job = *JOB.get_or_init(|| unsafe {
        let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        SetInformationJobObject(job, JobObjectExtendedLimitInformation, &limits as *const _ as *const c_void, std::mem::size_of_val(&limits) as u32);
        job as usize
    });
    if let Some(process) = child.raw_handle() {
        // SAFETY: both handles are live.
        unsafe { AssignProcessToJobObject(job as _, process as _) };
    }
}

fn drive_icon_key(letter: &str) -> String {
    format!("HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\DriveIcons\\{}", letter.trim_end_matches(':'))
}

fn set_drive_label(letter: &str, label: &str) {
    hidden("reg", &["add", &format!("{}\\DefaultLabel", drive_icon_key(letter)), "/ve", "/d", label, "/f"]);
}

fn clear_drive_label(letter: &str) {
    hidden("reg", &["delete", &drive_icon_key(letter), "/f"]);
}

fn winfsp_installed() -> bool {
    ["ProgramFiles(x86)", "ProgramFiles"]
        .iter()
        .filter_map(|v| std::env::var(v).ok())
        .any(|dir| std::path::Path::new(&dir).join("WinFsp").join("bin").join("winfsp-x64.dll").exists())
}

fn find_driver() -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(resources) = crate::core::events::resource_dir() {
        candidates.push(resources.join("vendor").join("link-fs-driver").join(DRIVER_EXE));
        candidates.push(resources.join(DRIVER_EXE));
    }
    // Development: run from the source tree (never in a release build, which would otherwise trust a path
    // that existed on the build machine).
    #[cfg(debug_assertions)]
    candidates.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("vendor").join("link-fs-driver").join(DRIVER_EXE));
    #[cfg(debug_assertions)]
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("vendor").join("link-fs-driver").join(DRIVER_EXE));
        candidates.push(cwd.join("..").join("vendor").join("link-fs-driver").join(DRIVER_EXE));
    }
    candidates.into_iter().find(|p| p.exists())
}

async fn spawn_driver(driver: &PathBuf, letter: &str, label: &str, port: u16, token: &str) -> Result<Child, LinkError> {
    let mut command = Command::new(driver);
    // The token goes through the driver's stdin, not its command line, which other processes can list.
    command
        .args(driver_args(letter, label, port))
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true)
        .creation_flags(0x0800_0000);
    let mut child = command.spawn().map_err(|e| format!("Could not start the drive driver: {}", e))?;
    tie_to_app_lifetime(&child);
    {
        use tokio::io::AsyncWriteExt;
        let mut stdin = child.stdin.take().ok_or("The drive driver has no input")?;
        stdin.write_all(&token_handoff(token)).await.map_err(|e| format!("Could not start the drive driver: {e}"))?;
        stdin.shutdown().await.ok();
    }

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let (ready_tx, mut ready_rx) = tokio::sync::mpsc::channel::<()>(2);
    for stream in [stdout.map(|s| Box::new(s) as Box<dyn tokio::io::AsyncRead + Unpin + Send>), stderr.map(|s| Box::new(s) as Box<dyn tokio::io::AsyncRead + Unpin + Send>)].into_iter().flatten() {
        let ready = ready_tx.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stream).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                log::info!("[WinFSP driver] {}", line);
                if line.contains(READY_MARKER) {
                    let _ = ready.send(()).await;
                }
            }
        });
    }
    drop(ready_tx);

    tokio::select! {
        _ = ready_rx.recv() => Ok(child),
        exited = child.wait() => Err(format!("The drive driver exited early ({})", exited.map(|s| s.to_string()).unwrap_or_default()).into()),
        // Without the ready marker, assume the driver is up once the timeout passes.
        _ = tokio::time::sleep(READY_TIMEOUT) => Ok(child),
    }
}

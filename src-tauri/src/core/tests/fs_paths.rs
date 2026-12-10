// The file server's path checks (core/fs_server.rs check_path): a paired device with file access may
// browse and change the user's files, but no path form, link or short name may carry it into
// credential stores, this app's own data, system folders, or the places Windows runs programs from.
#![cfg(windows)]

use std::path::Path;

use super::helpers::TempDir;
use crate::core::fs_server::Scope;
use crate::core::platform::Storage;

// The PC's scope: its drives, and Link's own data folder refused.
fn check_path(path: &str, write: bool) -> Result<std::path::PathBuf, crate::error::LinkError> {
    let storage = std::sync::Arc::new(crate::core::platform::windows::WindowsStorage);
    Scope::new(storage.roots(), vec![crate::core::identity::get_config_dir()], storage).check(path, write)
}

fn appdata() -> String {
    std::env::var("APPDATA").expect("APPDATA is set on Windows")
}

fn startup() -> String {
    format!("{}\\Microsoft\\Windows\\Start Menu\\Programs\\Startup", appdata())
}

fn denied(path: &str, write: bool) -> bool {
    check_path(path, write).is_err()
}

#[test]
fn ordinary_user_files_can_be_read_and_written() {
    let dir = TempDir::new("fs-ok");
    std::fs::write(dir.path().join("notes.txt"), b"x").unwrap();
    let file = dir.path().join("notes.txt").to_string_lossy().to_string();
    let resolved = check_path(&file, true).expect("a file in a user folder");
    assert_eq!(resolved.file_name().unwrap(), "notes.txt");
    assert!(!resolved.to_string_lossy().starts_with("\\\\"), "the operation runs on a plain drive path");
    // A file that does not exist yet, in folders that do not exist yet (a create).
    let new = dir.path().join("a").join("b").join("new.txt").to_string_lossy().to_string();
    assert!(check_path(&new, true).is_ok());
    // Forward slashes are accepted like backslashes.
    assert!(check_path(&file.replace('\\', "/"), false).is_ok());
}

#[test]
fn raw_device_and_network_path_forms_are_refused() {
    let dir = TempDir::new("fs-forms");
    let base = dir.path().to_string_lossy().to_string();
    for path in [
        format!("\\\\?\\{base}\\x.txt"),
        format!("//?/{base}/x.txt"),
        "\\\\.\\PhysicalDrive0".to_string(),
        "\\\\.\\C:".to_string(),
        "\\\\server\\share\\file.txt".to_string(),
        "//server/share/file.txt".to_string(),
        "\\\\?\\UNC\\server\\share".to_string(),
        "relative\\path.txt".to_string(),
        "\\no-drive.txt".to_string(),
        "C:no-separator.txt".to_string(),
        format!("{base}\\NUL"),
        format!("{base}\\con.txt"),
        format!("{base}\\COM1"),
        format!("{base}\\x.txt\0"),
    ] {
        assert!(denied(&path, false), "{path:?} should be refused");
    }
}

#[test]
fn alternate_data_streams_are_refused() {
    let dir = TempDir::new("fs-ads");
    std::fs::write(dir.path().join("a.txt"), b"x").unwrap();
    let file = dir.path().join("a.txt").to_string_lossy().to_string();
    assert!(denied(&format!("{file}:hidden"), true));
    assert!(denied(&format!("{file}::$DATA"), false));
}

#[test]
fn the_startup_folders_and_other_autostart_places_cannot_be_written() {
    let program_data = std::env::var("ProgramData").unwrap_or_else(|_| "C:\\ProgramData".into());
    let local = std::env::var("LOCALAPPDATA").unwrap();
    for path in [
        format!("{}\\evil.bat", startup()),
        format!("{}\\evil.lnk", startup().to_uppercase()),
        format!("{}\\Microsoft\\Windows\\Start Menu\\Programs\\StartUp\\evil.bat", program_data),
        format!("{}\\Microsoft\\Windows\\SendTo\\evil.lnk", appdata()),
        format!("{}\\Microsoft\\WindowsApps\\python.exe", local),
        format!("{}\\Programs\\SomeApp\\version.dll", local),
        // ".." does not get around it.
        format!("{}\\Microsoft\\..\\Microsoft\\Windows\\Start Menu\\Programs\\Startup\\evil.bat", appdata()),
    ] {
        assert!(denied(&path, true), "{path} must not be writable");
    }
    // Browsing the start menu is fine.
    assert!(check_path(&startup(), false).is_ok());
}

#[test]
fn system_folders_and_drive_roots_cannot_be_written() {
    let windows = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into());
    assert!(denied("C:\\", true));
    assert!(!denied("C:\\evil.txt", false), "the drive root may be listed and read");
    assert!(denied(&format!("{windows}\\System32\\evil.dll"), true));
    assert!(denied(&format!("{windows}\\System32\\drivers\\etc\\hosts"), false), "the system tree is not served at all");
    let users = Path::new(&std::env::var("USERPROFILE").unwrap()).to_path_buf();
    assert!(denied(&users.to_string_lossy(), true), "a profile folder itself is not renamed or deleted");
}

#[test]
fn credential_stores_and_this_apps_data_cannot_be_read() {
    let local = std::env::var("LOCALAPPDATA").unwrap();
    let home = std::env::var("USERPROFILE").unwrap();
    for path in [
        format!("{}\\Microsoft\\Credentials", appdata()),
        format!("{}\\Microsoft\\Protect\\S-1-5-21\\key", appdata()),
        format!("{}\\Microsoft\\Vault", local),
        format!("{}\\Microsoft\\Credentials\\ABC", local),
        format!("{}\\SomeVendor\\SomeBrowser\\User Data\\Default\\Login Data", local),
        format!("{}\\SomeVendor\\SomeBrowser\\Profiles\\x.default\\logins.json", appdata()),
        format!("{home}\\.ssh\\id_ed25519"),
        crate::core::identity::get_config_dir().join("key.pem").to_string_lossy().to_string(),
        crate::core::identity::get_config_dir().join("trusted-devices.json").to_string_lossy().to_string(),
    ] {
        assert!(denied(&path, false), "{path} must not be readable");
    }
}

/// Makes a junction with the system's own tool; junctions need no special rights.
fn junction(link: &Path, target: &str) -> bool {
    std::process::Command::new("cmd")
        .args(["/C", "mklink", "/J"])
        .arg(link)
        .arg(target)
        .output()
        .is_ok_and(|o| o.status.success())
}

#[test]
fn a_junction_cannot_carry_a_request_into_a_refused_folder() {
    let dir = TempDir::new("fs-junction");
    let to_startup = dir.path().join("innocent");
    if !junction(&to_startup, &startup()) {
        eprintln!("skipped: could not create a junction here");
        return;
    }
    let through = to_startup.join("evil.bat").to_string_lossy().to_string();
    assert!(denied(&through, true), "writing into Startup through a junction");

    let windows = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into());
    let to_windows = dir.path().join("docs");
    assert!(junction(&to_windows, &windows));
    assert!(denied(&to_windows.join("System32").join("config").to_string_lossy(), false), "reading the system tree through a junction");
    // The link itself names a refused folder once resolved, so it is refused too.
    assert!(denied(&to_windows.to_string_lossy(), false));
    let _ = std::fs::remove_dir(&to_startup);
    let _ = std::fs::remove_dir(&to_windows);
}

#[test]
fn a_short_8_3_name_is_judged_by_the_real_folder() {
    // "STARTU~1" style names resolve on disk to the long name before the check.
    let start_menu = format!("{}\\Microsoft\\Windows\\Start Menu", appdata());
    use std::os::windows::process::CommandExt;
    // Passed raw: cmd parses its own quotes, which the usual argument escaping would break.
    let output = std::process::Command::new("cmd").raw_arg(format!("/C for %I in (\"{start_menu}\") do @echo %~sI")).output();
    let Some(short) = output.ok().map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string()).filter(|s| !s.is_empty() && s.contains('~')) else {
        eprintln!("skipped: short names are off on this volume");
        return;
    };
    assert!(denied(&format!("{short}\\Programs\\Startup\\evil.bat"), true), "{short} slipped past the check");
}

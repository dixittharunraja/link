// Where the UI may make the core save received files, and what it may make the core send.

use std::path::Path;

use super::helpers::TempDir;
use crate::core::picked::{check_source, default_download_dir, Picks};

#[test]
fn only_picked_or_default_destinations_are_allowed() {
    let picks = Picks::default();
    let startup = r"C:\Users\someone\AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup";
    assert!(picks.check_destination(startup, &default_download_dir()).is_err(), "never picked");
    assert!(picks.check_destination("relative/folder", &default_download_dir()).is_err());

    let chosen = std::env::temp_dir().join("link-picked-test");
    picks.remember([chosen.as_path()]);
    assert!(picks.check_destination(&chosen.display().to_string(), &default_download_dir()).is_ok(), "the folder itself");
    assert!(picks.check_destination(&chosen.join("photo.jpg").display().to_string(), &default_download_dir()).is_ok(), "a file inside it");
    assert!(picks.check_destination(&chosen.join("..").join("elsewhere").display().to_string(), &default_download_dir()).is_err(), "no climbing out");
    assert!(picks.check_destination(&format!("{}-sibling", chosen.display()), &default_download_dir()).is_err(), "a sibling with the same prefix");
    assert!(picks.check_destination(&default_download_dir().join("x.txt").display().to_string(), &default_download_dir()).is_ok(), "the default folder");
    assert!(picks.check_destination(startup, &default_download_dir()).is_err(), "still never picked");
}

#[test]
fn link_settings_and_keys_are_never_sent() {
    let config = TempDir::new("picked-config");
    std::fs::write(config.path().join("key.pem"), b"secret").unwrap();
    assert!(check_source(&config.path().join("key.pem"), &[config.path().to_path_buf()]).is_err());
    assert!(check_source(&config.path().join("sub").join("..").join("key.pem"), &[config.path().to_path_buf()]).is_err());
    let other = TempDir::new("picked-other");
    std::fs::write(other.path().join("holiday.jpg"), b"jpg").unwrap();
    assert!(check_source(&other.path().join("holiday.jpg"), &[config.path().to_path_buf()]).is_ok());
    assert!(check_source(Path::new(r"C:\Windows\win.ini"), &[config.path().to_path_buf()]).is_ok(), "not Link's business otherwise");
    // Credential stores, the same list the file server refuses to remote devices.
    let home = std::env::var("USERPROFILE").unwrap();
    let appdata = std::env::var("APPDATA").unwrap();
    assert!(check_source(Path::new(&format!("{home}\\.ssh\\id_ed25519")), &[config.path().to_path_buf()]).is_err());
    assert!(check_source(Path::new(&format!("{appdata}\\Microsoft\\Credentials\\ABC")), &[config.path().to_path_buf()]).is_err());
    assert!(check_source(Path::new(&format!("{appdata}\\Microsoft\\Protect\\S-1-5-21\\key")), &[config.path().to_path_buf()]).is_err());
}

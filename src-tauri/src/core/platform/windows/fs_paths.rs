// Which path forms the file server accepts on Windows (core/fs_server.rs resolves and checks the rest).

use crate::error::LinkError;

// DOS device names reach a device, not a file, whatever folder or extension they carry.
fn is_device_name(component: &str) -> bool {
    let stem = component.split('.').next().unwrap_or("").trim_end_matches([' ', '.']).to_ascii_lowercase();
    matches!(stem.as_str(), "con" | "prn" | "aux" | "nul" | "conin$" | "conout$" | "clock$")
        || ((stem.starts_with("com") || stem.starts_with("lpt")) && stem.len() == 4 && stem.as_bytes()[3].is_ascii_digit())
}

/// Refuses path forms that bypass ordinary path handling: \\?\ and \\.\ prefixes, UNC shares, device
/// names, alternate data streams ("file.txt:stream"), and anything not rooted at a drive.
pub fn path_syntax(raw: &str) -> Result<(), LinkError> {
    let bad = |why: &str| Err(format!("Access Denied: {why}.").into());
    if raw.contains('\0') {
        return bad("invalid path");
    }
    let unified = raw.replace('/', "\\");
    if unified.starts_with("\\\\") {
        return bad("network, device and raw paths are not served");
    }
    let bytes = unified.as_bytes();
    if bytes.len() < 3 || !bytes[0].is_ascii_alphabetic() || bytes[1] != b':' || bytes[2] != b'\\' {
        return bad("the path must start with a drive, like C:\\");
    }
    if unified[2..].contains(':') {
        return bad("alternate data streams are not served");
    }
    if unified.split('\\').skip(1).any(is_device_name) {
        return bad("device names are not served");
    }
    Ok(())
}

//! The error every UI command returns: a stable code the UI can act on and translate, plus an English message
//! for the log. The UI must decide by `code`, never by the message text, so wording can change freely.

use serde::ser::{Serialize, SerializeStruct, Serializer};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ErrorCode {
    /// The user said no (a native confirmation, a pairing prompt). Not worth an error dialog.
    Cancelled,
    /// The other device runs a Link version that cannot talk to this one.
    Version,
    /// This platform or build does not offer the feature.
    Unsupported,
    /// A per-device permission switch, or this PC's own rules, refused it.
    PermissionDenied,
    /// The device, file, folder or session asked for does not exist (any more).
    NotFound,
    /// The other device or a safety check refused it (a URL, a path, a certificate).
    Refused,
    /// The other device could not be reached, or the connection dropped.
    Unreachable,
    /// Anything else; the message says what.
    Other,
}

impl ErrorCode {
    /// The code a name stands for (as the phone sends it); an unknown name is Other. Used by mobile.rs.
    #[cfg_attr(not(target_os = "android"), allow(dead_code))]
    pub fn from_name(name: &str) -> Self {
        [
            ErrorCode::Cancelled, ErrorCode::Version, ErrorCode::Unsupported, ErrorCode::PermissionDenied,
            ErrorCode::NotFound, ErrorCode::Refused, ErrorCode::Unreachable,
        ]
        .into_iter()
        .find(|c| c.as_str() == name)
        .unwrap_or(ErrorCode::Other)
    }

    pub fn as_str(self) -> &'static str {
        match self {
            ErrorCode::Cancelled => "cancelled",
            ErrorCode::Version => "version",
            ErrorCode::Unsupported => "unsupported",
            ErrorCode::PermissionDenied => "permissionDenied",
            ErrorCode::NotFound => "notFound",
            ErrorCode::Refused => "refused",
            ErrorCode::Unreachable => "unreachable",
            ErrorCode::Other => "other",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LinkError {
    pub code: ErrorCode,
    pub message: String,
}

// The constructors serve the desktop core; the Android build (no core) only passes errors through.
#[cfg_attr(target_os = "android", allow(dead_code))]
impl LinkError {
    pub fn new(code: ErrorCode, message: impl Into<String>) -> Self {
        Self { code, message: message.into() }
    }

    /// Any error with a message, for wrapping a lower-level failure (`.map_err(LinkError::other)`).
    pub fn other(err: impl std::fmt::Display) -> Self {
        Self::new(ErrorCode::Other, err.to_string())
    }

    pub fn cancelled(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::Cancelled, message)
    }

    pub fn unsupported(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::Unsupported, message)
    }

    pub fn not_found(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::NotFound, message)
    }

    pub fn refused(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::Refused, message)
    }

    pub fn unreachable(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::Unreachable, message)
    }
}

impl std::fmt::Display for LinkError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for LinkError {}

// Core code still reports most failures as text; that text arrives as `Other`. A failure the UI must tell apart
// is built with one of the constructors above where it happens.
impl From<String> for LinkError {
    fn from(message: String) -> Self {
        Self::new(ErrorCode::Other, message)
    }
}

impl From<&str> for LinkError {
    fn from(message: &str) -> Self {
        Self::new(ErrorCode::Other, message)
    }
}

impl From<std::io::Error> for LinkError {
    fn from(err: std::io::Error) -> Self {
        let code = match err.kind() {
            std::io::ErrorKind::NotFound => ErrorCode::NotFound,
            std::io::ErrorKind::PermissionDenied => ErrorCode::PermissionDenied,
            std::io::ErrorKind::ConnectionRefused | std::io::ErrorKind::ConnectionReset | std::io::ErrorKind::TimedOut => ErrorCode::Unreachable,
            _ => ErrorCode::Other,
        };
        Self::new(code, err.to_string())
    }
}

impl Serialize for LinkError {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut s = serializer.serialize_struct("LinkError", 2)?;
        s.serialize_field("code", self.code.as_str())?;
        s.serialize_field("message", &self.message)?;
        s.end()
    }
}

/// What every UI command returns (the desktop commands; Android goes through mobile.rs).
#[cfg(not(target_os = "android"))]
pub type CmdResult<T> = Result<T, LinkError>;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_ui_receives_a_code_and_a_message() {
        let json = serde_json::to_value(LinkError::cancelled("Not saved")).unwrap();
        assert_eq!(json, serde_json::json!({ "code": "cancelled", "message": "Not saved" }));
    }

    #[test]
    fn plain_text_from_core_code_is_other_and_io_errors_keep_their_kind() {
        assert_eq!(LinkError::from("boom").code, ErrorCode::Other);
        assert_eq!(LinkError::from(String::from("boom")).message, "boom");
        let missing = std::io::Error::new(std::io::ErrorKind::NotFound, "gone");
        assert_eq!(LinkError::from(missing).code, ErrorCode::NotFound);
    }

    #[test]
    fn the_phones_code_names_map_back() {
        assert_eq!(ErrorCode::from_name("version"), ErrorCode::Version);
        assert_eq!(ErrorCode::from_name("permissionDenied"), ErrorCode::PermissionDenied);
        assert_eq!(ErrorCode::from_name("nonsense"), ErrorCode::Other);
    }

    #[test]
    fn every_code_has_a_distinct_name() {
        let all = [
            ErrorCode::Cancelled, ErrorCode::Version, ErrorCode::Unsupported,
            ErrorCode::PermissionDenied, ErrorCode::NotFound, ErrorCode::Refused, ErrorCode::Unreachable, ErrorCode::Other,
        ];
        let names: std::collections::HashSet<_> = all.iter().map(|c| c.as_str()).collect();
        assert_eq!(names.len(), all.len());
    }
}

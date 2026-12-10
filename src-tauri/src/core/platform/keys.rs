// Sealing the identity's private key at rest (the Android Keystore, Windows DPAPI).

/// The key store cannot answer right now (busy, a passing system error): the caller tries again later rather
/// than treating the sealed key as lost.
#[derive(Debug, uniffi::Error)]
pub enum KeyError {
    Unavailable { reason: String },
}

impl std::fmt::Display for KeyError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            KeyError::Unavailable { reason } => write!(f, "the key store is not available: {reason}"),
        }
    }
}

impl std::error::Error for KeyError {}

// An exception the host did not map (a bug in an adapter) becomes "not available", never a panic in the core.
impl From<uniffi::UnexpectedUniFFICallbackError> for KeyError {
    fn from(e: uniffi::UnexpectedUniFFICallbackError) -> Self {
        KeyError::Unavailable { reason: e.reason }
    }
}

/// Seals the identity's private key at rest, so a copy of the app's files does not yield it.
#[uniffi::export(with_foreign)]
pub trait KeyProtection: Send + Sync {
    /// The sealed bytes; None when this platform cannot seal (the key is then kept as plain PEM).
    fn seal(&self, plain: Vec<u8>) -> Result<Option<Vec<u8>>, KeyError>;
    /// What `seal` produced, opened; None when it can never open (another key, a changed byte); an error
    /// when the key store cannot answer now.
    fn open(&self, sealed: Vec<u8>) -> Result<Option<Vec<u8>>, KeyError>;
}

/// A platform with nothing to seal with: the key stays in the data folder, protected by its permissions.
#[cfg(any(test, not(any(windows, mobile))))]
pub struct NoKeyProtection;

#[cfg(any(test, not(any(windows, mobile))))]
impl KeyProtection for NoKeyProtection {
    fn seal(&self, _plain: Vec<u8>) -> Result<Option<Vec<u8>>, KeyError> {
        Ok(None)
    }
    fn open(&self, _sealed: Vec<u8>) -> Result<Option<Vec<u8>>, KeyError> {
        Ok(None)
    }
}

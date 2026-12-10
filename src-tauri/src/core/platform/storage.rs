// The device's storage: volumes, provider documents, media and free space.

/// A storage volume the file server shows (a drive on a PC; internal storage or a card on a phone).
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct StorageRoot {
    pub path: String,
    pub label: String,
    pub total_bytes: u64,
    pub free_bytes: u64,
}

/// A document's name and size, as its provider reports them (a phone's `content://` items).
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct DocumentInfo {
    pub name: String,
    pub size: Option<u64>,
}

/// The device's storage, where it differs between platforms. Calls may be slow (a media database, a card); the
/// core makes them off its runtime (`blocking`).
#[uniffi::export(with_foreign)]
pub trait Storage: Send + Sync {
    /// The volumes the file server shows.
    fn roots(&self) -> Vec<StorageRoot>;
    /// A provider's document (`content://`) opened as a file descriptor the core then owns and closes; None
    /// when it cannot be opened.
    fn open_document(&self, uri: String, write: bool) -> Option<i32>;
    /// A provider document's display name and size.
    fn describe(&self, uri: String) -> Option<DocumentInfo>;
    /// Paths of the newest photos, newest first; with `before_ms`, only those changed before it (the next page).
    fn recent_photos(&self, limit: u32, before_ms: u64) -> Vec<String>;
    /// A JPEG of the image at `path` (any format the system decodes), at most `max_px` on its longer side, upright.
    fn thumbnail(&self, path: String, max_px: u32, quality: u8) -> Option<Vec<u8>>;
    /// A file was saved: the gallery and other apps should see it.
    fn media_saved(&self, path: String);
    /// Bytes that may still be written on the volume holding `path` (counting what the system can free).
    fn allocatable_bytes(&self, path: String) -> Option<u64>;
}

/// A platform without these abilities: every answer is "cannot".
pub struct NoStorage;

impl Storage for NoStorage {
    fn roots(&self) -> Vec<StorageRoot> {
        Vec::new()
    }
    fn open_document(&self, _uri: String, _write: bool) -> Option<i32> {
        None
    }
    fn describe(&self, _uri: String) -> Option<DocumentInfo> {
        None
    }
    fn recent_photos(&self, _limit: u32, _before_ms: u64) -> Vec<String> {
        Vec::new()
    }
    fn thumbnail(&self, _path: String, _max_px: u32, _quality: u8) -> Option<Vec<u8>> {
        None
    }
    fn media_saved(&self, _path: String) {}
    fn allocatable_bytes(&self, _path: String) -> Option<u64> {
        None
    }
}

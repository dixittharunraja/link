use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

use base64::Engine;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::core::transport::DeviceManager;

// The "Recent photos" strip: the newest photos on a paired phone, read on demand. Nothing is synced; only small
// thumbnails are cached.
//
// Wire format (the phone's file server, LinkFsServer.java, on the same connection as listing and reading):
//   recentPhotos { limit (<= 60), before? (ms, continue after the last photo of the previous page) }
//       -> { success, photos: [{ path, name, size, modified (ms) }] }, newest first
//   thumbnail { path, max (longest side, 64..4096), quality (30..95) }
//       -> binary frame carrying a JPEG (the phone applies EXIF rotation and converts PNG / WebP / HEIC to JPEG)
// The file explorer uses the same thumbnails for image files on the phone. They are cached on disk (see photo_thumbnail).
// A photo's bytes are fetched with the ordinary "read" action only when it is saved, opened or copied.

const THUMB_SIDE: u32 = 256;
const THUMB_QUALITY: u32 = 70;
// The viewer's preview: big enough to look sharp on a normal screen, far smaller than the original.
const PREVIEW_SIDE_LIMIT: u32 = 2048;
const PREVIEW_QUALITY: u32 = 75;
// Copying to the clipboard asks the phone for a full-size JPEG when the original is not a format decoded here.
#[cfg(desktop)]
const COPY_SIDE: u32 = 4096;
#[cfg(desktop)]
const COPY_QUALITY: u32 = 92;
// Originals larger than this are converted on the phone instead of being pulled over the network and decoded here.
#[cfg(desktop)]
const MAX_ORIGINAL_BYTES: u64 = 40 * 1024 * 1024;
#[cfg(desktop)]
const READ_CHUNK: u64 = 4 * 1024 * 1024;

fn extension_of(path: &str) -> String {
    path.rsplit('.').next().map(|e| e.to_ascii_lowercase()).unwrap_or_default()
}

/// Formats decoded on this PC. JPEG and HEIC go through the phone instead, which also applies their rotation.
#[cfg(desktop)]
fn decodes_here(path: &str) -> bool {
    matches!(extension_of(path).as_str(), "png" | "webp" | "gif" | "bmp")
}

fn data_url(jpeg: &[u8]) -> String {
    format!("data:image/jpeg;base64,{}", base64::engine::general_purpose::STANDARD.encode(jpeg))
}

// Cached thumbnails kept on disk; past the high mark the oldest are removed down to the low mark.
const CACHE_HIGH: usize = 4000;
const CACHE_LOW: usize = 3000;
static CACHE_WRITES: AtomicU32 = AtomicU32::new(0);

/// Writes one cached thumbnail (temp file, then rename, so a half-written one is never read) and
/// now and then trims the cache.
fn store_thumbnail(file: &Path, jpeg: &[u8]) {
    let Some(dir) = file.parent() else { return };
    if std::fs::create_dir_all(dir).is_err() {
        return;
    }
    let partial = file.with_extension("part");
    if std::fs::write(&partial, jpeg).is_err() || std::fs::rename(&partial, file).is_err() {
        let _ = std::fs::remove_file(&partial);
        return;
    }
    if CACHE_WRITES.fetch_add(1, Ordering::Relaxed).is_multiple_of(200) {
        trim_cache(dir);
    }
}

fn trim_cache(dir: &Path) {
    let Ok(read) = std::fs::read_dir(dir) else { return };
    let mut files: Vec<(std::time::SystemTime, PathBuf)> =
        read.flatten().filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path()))).collect();
    if files.len() <= CACHE_HIGH {
        return;
    }
    files.sort();
    for (_, path) in files.iter().take(files.len() - CACHE_LOW) {
        let _ = std::fs::remove_file(path);
    }
}

/// Decodes image bytes to the RGBA pixels the clipboard wants.
#[cfg(desktop)]
fn to_rgba(bytes: &[u8]) -> Result<(usize, usize, Vec<u8>), crate::error::LinkError> {
    let image = image::load_from_memory(bytes).map_err(|e| format!("Could not read the image: {}", e))?.to_rgba8();
    Ok((image.width() as usize, image.height() as usize, image.into_raw()))
}

// Largest allocation one thumbnail decode may make (a 50 MP RGBA image is about 200 MB).
const THUMB_DECODE_LIMIT: u64 = 256 * 1024 * 1024;

/// A JPEG of a local image at most `max_side` pixels on its longest side, turned upright by its
/// EXIF orientation: the `thumbnail` action of this PC's own file server (fs_server.rs), for a phone
/// browsing it. Blocking: call off the async threads.
pub fn thumbnail_jpeg(path: &Path, max_side: u32, quality: u8) -> Result<Vec<u8>, crate::error::LinkError> {
    let image = if needs_system_decoder(&path.to_string_lossy()) { crate::core::platform::os::system_thumbnail(path, max_side)? } else { decode_thumbnail(path, max_side)? };
    let mut jpeg = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, quality)
        .encode_image(&image.to_rgb8())
        .map_err(crate::error::LinkError::other)?;
    Ok(jpeg)
}

/// A photo the file server lists: an image by its extension.
pub(crate) fn is_image_name(name: &str) -> bool {
    matches!(extension_of(name).as_str(), "jpg" | "jpeg" | "png" | "webp" | "gif" | "bmp" | "heic" | "heif")
}

/// HEIC/HEIF (iPhone and many Android cameras) and AVIF, which the image crate cannot decode; the OS decodes
/// them (platform::os::system_thumbnail).
fn needs_system_decoder(path: &str) -> bool {
    matches!(extension_of(path).as_str(), "heic" | "heif" | "hif" | "avif")
}

fn decode_thumbnail(path: &Path, max_side: u32) -> Result<image::DynamicImage, crate::error::LinkError> {
    use image::ImageDecoder;
    let cannot = |e: image::ImageError| format!("Cannot decode this image: {}", e);
    let mut reader = image::ImageReader::open(path).map_err(crate::error::LinkError::other)?.with_guessed_format().map_err(crate::error::LinkError::other)?;
    let mut limits = image::Limits::default();
    limits.max_alloc = Some(THUMB_DECODE_LIMIT);
    reader.limits(limits);
    let mut decoder = reader.into_decoder().map_err(cannot)?;
    let orientation = decoder.orientation().unwrap_or(image::metadata::Orientation::NoTransforms);
    let mut image = image::DynamicImage::from_decoder(decoder).map_err(cannot)?;
    image.apply_orientation(orientation);
    if image.width().max(image.height()) > max_side {
        image = image.thumbnail(max_side, max_side);
    }
    Ok(image)
}

impl DeviceManager {
    /// Newest photos on the phone, as the array the phone returned (see the wire format above).
    pub async fn recent_photos(&self, device_id: &str, limit: u32, before: Option<i64>) -> Result<Value, crate::error::LinkError> {
        let mut args = json!({ "limit": limit.clamp(1, 60) });
        if let Some(before) = before.filter(|b| *b > 0) {
            args["before"] = json!(before);
        }
        let reply = self.fs_request(device_id, "recentPhotos", args).await?;
        Ok(reply.get("photos").cloned().unwrap_or_else(|| json!([])))
    }

    /// A small JPEG of one photo, as a data URL an <img> can show. Thumbnails are kept on disk,
    /// keyed by the photo's path, size and modification time, so a folder opened again (or the
    /// strip reopened after a restart) costs no decode on the phone. The explorer and the strip
    /// pass the size and time from their listings; without them a stat reads them first.
    ///
    /// `max` asks for a larger JPEG (the viewer's screen-sized preview). Those are made on demand
    /// and not stored on disk, so browsing photos leaves no cache behind; the viewer keeps a few in memory.
    pub async fn photo_thumbnail(&self, device_id: &str, path: &str, known: Option<(u64, u64)>, max: Option<u32>) -> Result<String, crate::error::LinkError> {
        if let Some(side) = max.filter(|side| *side > THUMB_SIDE) {
            let jpeg = self.photo_jpeg(device_id, path, side.min(PREVIEW_SIDE_LIMIT), PREVIEW_QUALITY).await?;
            return Ok(data_url(&jpeg));
        }
        let stamp = match known {
            Some(stamp) => Some(stamp),
            None => self
                .fs_request(device_id, "stat", json!({ "path": path }))
                .await
                .ok()
                .and_then(|stat| Some((stat.get("size")?.as_u64()?, stat.get("mtime")?.as_u64()?))),
        };
        let cache_file = match stamp {
            Some((size, mtime)) => Some(self.thumbnail_cache_file(device_id, path, size, mtime).await),
            None => None,
        };
        if let Some(file) = &cache_file
            && let Ok(jpeg) = tokio::fs::read(file).await {
                return Ok(data_url(&jpeg));
            }
        let jpeg = self.photo_jpeg(device_id, path, THUMB_SIDE, THUMB_QUALITY).await?;
        if let Some(file) = cache_file {
            let bytes = jpeg.clone();
            tokio::task::spawn_blocking(move || store_thumbnail(&file, &bytes));
        }
        Ok(data_url(&jpeg))
    }

    /// Where the thumbnail of this version (size and modification time) of a photo is cached.
    async fn thumbnail_cache_file(&self, device_id: &str, path: &str, size: u64, mtime: u64) -> PathBuf {
        let dir = self.platform().cache_dir.join("thumbnails");
        let key = Sha256::digest(format!("{}\n{}\n{}\n{}\n{}", device_id, path, size, mtime, THUMB_SIDE).as_bytes());
        dir.join(format!("{}.jpg", hex::encode(&key[..16])))
    }

    async fn photo_jpeg(&self, device_id: &str, path: &str, side: u32, quality: u32) -> Result<Vec<u8>, crate::error::LinkError> {
        let reply = self.fs_request_data(device_id, false, "thumbnail", json!({ "path": path, "max": side, "quality": quality })).await?;
        (reply.data.filter(|d| !d.is_empty()).ok_or_else(|| "The phone sent no image data".to_string())).map_err(crate::error::LinkError::from)
    }

    #[cfg(desktop)]
    async fn read_whole(&self, device_id: &str, path: &str, size: u64) -> Result<Vec<u8>, crate::error::LinkError> {
        let mut bytes = Vec::with_capacity(size as usize);
        let mut offset = 0;
        while offset < size {
            let chunk = self.fs_read(device_id, path, offset, READ_CHUNK.min(size - offset)).await?;
            if chunk.is_empty() {
                break;
            }
            offset += chunk.len() as u64;
            bytes.extend_from_slice(&chunk);
        }
        Ok(bytes)
    }

    /// Puts a photo on this PC's clipboard as an image. PNG / WebP / GIF / BMP originals are copied as they are (a screenshot
    /// stays sharp); anything else, or anything that will not decode, is converted to a full-size JPEG by the phone.
    #[cfg(desktop)]
    pub async fn copy_photo_to_clipboard(&self, device_id: &str, path: &str) -> Result<(), crate::error::LinkError> {
        let mut decoded = None;
        if decodes_here(path) {
            let (_, size) = self.fs_stat(device_id, path).await?;
            if size > 0 && size <= MAX_ORIGINAL_BYTES {
                let bytes = self.read_whole(device_id, path, size).await?;
                decoded = tokio::task::spawn_blocking(move || to_rgba(&bytes)).await.map_err(crate::error::LinkError::other)?.ok();
            }
        }
        let (width, height, rgba) = match decoded {
            Some(done) => done,
            None => {
                let jpeg = self.photo_jpeg(device_id, path, COPY_SIDE, COPY_QUALITY).await?;
                tokio::task::spawn_blocking(move || to_rgba(&jpeg)).await.map_err(crate::error::LinkError::other)??
            }
        };
        tokio::task::spawn_blocking(move || {
            let mut clipboard = arboard::Clipboard::new().map_err(crate::error::LinkError::other)?;
            clipboard
                .set_image(arboard::ImageData { width, height, bytes: std::borrow::Cow::Owned(rgba) })
                .map_err(|e| crate::error::LinkError::from(format!("Could not copy the image: {}", e)))
        })
        .await
        .map_err(crate::error::LinkError::other)?
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picks_formats_by_extension() {
        assert!(decodes_here("/storage/emulated/0/Pictures/Screenshots/Screenshot_1.PNG"));
        assert!(decodes_here("a.webp"));
        assert!(!decodes_here("/DCIM/Camera/IMG_1.jpg"));
        assert!(!decodes_here("/DCIM/Camera/IMG_2.heic"));
        assert!(!decodes_here("noextension"));
    }

    #[test]
    fn decodes_a_png_to_rgba() {
        let mut png = Vec::new();
        let source = image::RgbaImage::from_pixel(3, 2, image::Rgba([10, 20, 30, 255]));
        image::DynamicImage::ImageRgba8(source).write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png).unwrap();
        let (width, height, rgba) = to_rgba(&png).unwrap();
        assert_eq!((width, height, rgba.len()), (3, 2, 3 * 2 * 4));
        assert_eq!(&rgba[..4], &[10, 20, 30, 255]);
        assert!(to_rgba(b"not an image").is_err());
    }

    #[test]
    fn makes_a_bounded_jpeg_thumbnail() {
        let dir = std::env::temp_dir().join(format!("link-thumb-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("wide.png");
        image::RgbImage::from_pixel(400, 100, image::Rgb([200, 10, 10])).save(&file).unwrap();
        let thumb = image::load_from_memory(&thumbnail_jpeg(&file, 100, 70).unwrap()).unwrap();
        assert_eq!((thumb.width(), thumb.height()), (100, 25));
        std::fs::write(dir.join("bad.png"), b"not an image").unwrap();
        assert!(thumbnail_jpeg(&dir.join("bad.png"), 100, 70).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }
}

// HEIC, HEIF and AVIF pictures decoded by Windows (WIC), for the file server's thumbnails.

use std::path::Path;

use windows::core::{w, HSTRING};
use windows::Win32::Foundation::GENERIC_READ;
use windows::Win32::Graphics::Imaging::*;
use windows::Win32::System::Com::StructuredStorage::PROPVARIANT;
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED};

struct Com(bool);
impl Drop for Com {
    fn drop(&mut self) {
        if self.0 {
            // SAFETY: pairs the CoInitializeEx that succeeded on this same thread.
            unsafe { CoUninitialize() };
        }
    }
}

/// Decodes the first frame scaled inside the decoder (WIC's Fant scaler reads only what it needs, so a 48 MP HEIC
/// is never expanded in full), then turns it upright: WIC decoders report the orientation but never apply it.
pub fn thumbnail(path: &Path, max_side: u32) -> Result<image::DynamicImage, crate::error::LinkError> {
    let fail = |what: &str, e: windows::core::Error| format!("Cannot decode this image ({}): {}", what, e.message());
    // SAFETY: COM is initialised on this thread first; every interface below is used only within this block, and every out value is a local.
    unsafe {
        // A blocking-pool thread may already be in COM; only a successful init here is undone.
        let _com = Com(CoInitializeEx(None, COINIT_MULTITHREADED).is_ok());
        let factory: IWICImagingFactory =
            CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER).map_err(|e| fail("imaging", e))?;
        let decoder = factory
            .CreateDecoderFromFilename(&HSTRING::from(path.as_os_str()), None, GENERIC_READ, WICDecodeMetadataCacheOnDemand)
            .map_err(|e| fail("no Windows codec for this format; install Microsoft's HEIF or AV1 extension", e))?;
        let frame = decoder.GetFrame(0).map_err(|e| fail("frame", e))?;
        let (mut width, mut height) = (0u32, 0u32);
        frame.GetSize(&mut width, &mut height).map_err(|e| fail("size", e))?;
        if width == 0 || height == 0 {
            return Err("Cannot decode this image: it is empty".into());
        }
        let scale = (max_side as f64 / width.max(height) as f64).min(1.0);
        let (w, h) = (((width as f64 * scale).round() as u32).max(1), ((height as f64 * scale).round() as u32).max(1));
        let scaler = factory.CreateBitmapScaler().map_err(|e| fail("scaler", e))?;
        scaler.Initialize(&frame, w, h, WICBitmapInterpolationModeFant).map_err(|e| fail("scale", e))?;
        let converter = factory.CreateFormatConverter().map_err(|e| fail("converter", e))?;
        converter
            .Initialize(&scaler, &GUID_WICPixelFormat24bppRGB, WICBitmapDitherTypeNone, None, 0.0, WICBitmapPaletteTypeCustom)
            .map_err(|e| fail("convert", e))?;
        let stride = w * 3;
        let mut pixels = vec![0u8; (stride * h) as usize];
        converter.CopyPixels(std::ptr::null(), stride, &mut pixels).map_err(|e| fail("pixels", e))?;
        let rgb = image::RgbImage::from_raw(w, h, pixels).ok_or("Cannot decode this image: bad size")?;
        let mut image = image::DynamicImage::ImageRgb8(rgb);
        if let Some(orientation) = orientation(&frame).and_then(image::metadata::Orientation::from_exif) {
            image.apply_orientation(orientation);
        }
        Ok(image)
    }
}

/// The EXIF-style orientation (1-8) the decoder reports, if any.
///
/// # Safety
/// `frame` is a live frame of a decoder, used on the thread whose COM apartment created it.
unsafe fn orientation(frame: &IWICBitmapFrameDecode) -> Option<u8> {
    // SAFETY: frame is a live decoder frame (see the function's safety section).
    let reader = unsafe { frame.GetMetadataQueryReader() }.ok()?;
    let mut value = PROPVARIANT::default();
    // SAFETY: value is a valid PROPVARIANT for the call to fill; the name is a static string.
    unsafe { reader.GetMetadataByName(w!("System.Photo.Orientation"), &mut value) }.ok()?;
    u16::try_from(&value).ok().and_then(|v| u8::try_from(v).ok())
}

#[cfg(test)]
mod tests {
    /// Writes a real HEIC with Windows' own HEIF encoder (left half red, right half blue), then thumbnails it through
    /// the WIC path. Needs Microsoft's HEIF and HEVC extensions, so it is not part of the normal run.
    #[test]
    #[ignore]
    fn thumbnails_a_heic_through_windows() {
        use windows::Win32::Foundation::GENERIC_WRITE;
        use windows::Win32::Graphics::Imaging::*;
        use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED};
        let file = std::env::temp_dir().join(format!("link-thumb-test-{}.heic", std::process::id()));
        let (w, h) = (400u32, 200u32);
        // 32bpp BGR (the fourth byte is unused): the pixel format Windows' HEIF encoder takes.
        let mut bgr = Vec::with_capacity((w * h * 4) as usize);
        for _ in 0..h {
            for x in 0..w {
                bgr.extend_from_slice(if x < w / 2 { &[0, 0, 255, 255] } else { &[255, 0, 0, 255] });
            }
        }
        // SAFETY: test set-up: COM calls with arguments that live across each call.
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            let factory: IWICImagingFactory = CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER).unwrap();
            let stream = factory.CreateStream().unwrap();
            stream.InitializeFromFilename(&windows::core::HSTRING::from(file.as_os_str()), GENERIC_WRITE.0).unwrap();
            let encoder = factory.CreateEncoder(&GUID_ContainerFormatHeif, std::ptr::null()).expect("HEIF encoder (needs the HEIF and HEVC extensions)");
            encoder.Initialize(&stream, WICBitmapEncoderNoCache).unwrap();
            let (mut frame, mut options) = (None, None);
            encoder.CreateNewFrame(&mut frame, &mut options).unwrap();
            let frame = frame.unwrap();
            frame.Initialize(options.as_ref()).unwrap();
            frame.SetSize(w, h).unwrap();
            let mut format = GUID_WICPixelFormat32bppBGR;
            frame.SetPixelFormat(&mut format).unwrap();
            assert_eq!(format, GUID_WICPixelFormat32bppBGR, "the HEIF encoder wants another pixel format");
            frame.WritePixels(h, w * 4, &bgr).unwrap();
            frame.Commit().unwrap();
            encoder.Commit().unwrap();
        }
        let thumb = image::load_from_memory(&crate::core::photos::thumbnail_jpeg(&file, 100, 90).unwrap()).unwrap().to_rgb8();
        let _ = std::fs::remove_file(&file);
        assert_eq!((thumb.width(), thumb.height()), (100, 50));
        let (left, right) = (thumb.get_pixel(20, 25), thumb.get_pixel(80, 25));
        assert!(left[0] > 180 && left[2] < 80, "left should be red, got {:?}", left);
        assert!(right[2] > 180 && right[0] < 80, "right should be blue, got {:?}", right);
    }
}

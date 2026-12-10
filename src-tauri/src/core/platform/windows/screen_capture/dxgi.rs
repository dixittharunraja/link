// DXGI Desktop Duplication, the Windows side of screen_capture: opens a monitor's output on its GPU and
// copies out only the parts of the desktop that changed, with the pointer drawn in.

use std::ops::Range;
use std::time::Duration;

use windows::core::Interface;
use windows::Win32::Foundation::{HMODULE, RECT};
use windows::Win32::Graphics::Direct3D::D3D_DRIVER_TYPE_UNKNOWN;
use windows::Win32::Graphics::Direct3D11::{
    D3D11CreateDevice, ID3D11Device, ID3D11DeviceContext, ID3D11Resource, ID3D11Texture2D, D3D11_CPU_ACCESS_READ,
    D3D11_CREATE_DEVICE_BGRA_SUPPORT, D3D11_MAPPED_SUBRESOURCE, D3D11_MAP_READ, D3D11_SDK_VERSION, D3D11_TEXTURE2D_DESC,
    D3D11_USAGE_STAGING,
};
use windows::Win32::Graphics::Dxgi::Common::{DXGI_MODE_ROTATION_ROTATE180, DXGI_MODE_ROTATION_ROTATE270, DXGI_MODE_ROTATION_ROTATE90};
use windows::Win32::Graphics::Dxgi::{
    CreateDXGIFactory1, IDXGIAdapter, IDXGIFactory1, IDXGIOutput1, IDXGIOutputDuplication, IDXGIResource,
    DXGI_ERROR_WAIT_TIMEOUT, DXGI_OUTDUPL_FRAME_INFO, DXGI_OUTDUPL_MOVE_RECT,
};

pub enum Waited {
    /// Nothing happened within the wait.
    Idle,
    /// Only the mouse pointer moved.
    PointerOnly,
    /// The desktop changed; call [`Duplication::copy_picture`] to have it.
    Picture,
}

pub struct Duplication {
    device: ID3D11Device,
    context: ID3D11DeviceContext,
    duplication: IDXGIOutputDuplication,
    staging: Option<(ID3D11Texture2D, u32, u32)>,
    /// The frame acquired by the last wait and not released yet, and the size of its list of
    /// changed areas.
    held: Option<(IDXGIResource, u32)>,
    /// No frame acquired yet: the first one is the whole desktop, whether or not it changed.
    first: bool,
    /// Clockwise quarter turns from the GPU's picture to the desktop (a monitor turned to
    /// portrait). The GPU hands the picture over unrotated.
    turns: u8,
    pub width: u32,
    pub height: u32,
    /// Where the monitor sits on the desktop.
    pub origin: (i32, i32),
}

// SAFETY: the duplication is created and used on one thread at a time (it moves with the
// capturer that owns it, never shared), and D3D11 devices made without the single-threaded flag
// may be used from any thread.
unsafe impl Send for Duplication {}

impl Duplication {
    /// Duplicates the monitor whose id (its `HMONITOR`) is `monitor_id`.
    pub fn open(monitor_id: u32) -> Result<Self, crate::error::LinkError> {
        // SAFETY: plain COM calls; every returned interface is owned and released on drop.
        unsafe {
            let factory: IDXGIFactory1 = CreateDXGIFactory1().map_err(crate::error::LinkError::other)?;
            let mut adapter_index = 0;
            while let Ok(adapter) = factory.EnumAdapters1(adapter_index) {
                adapter_index += 1;
                let mut output_index = 0;
                while let Ok(output) = adapter.EnumOutputs(output_index) {
                    output_index += 1;
                    let description = output.GetDesc().map_err(crate::error::LinkError::other)?;
                    if description.Monitor.0 as usize as u32 != monitor_id {
                        continue;
                    }
                    let turns = match description.Rotation {
                        DXGI_MODE_ROTATION_ROTATE90 => 1,
                        DXGI_MODE_ROTATION_ROTATE180 => 2,
                        DXGI_MODE_ROTATION_ROTATE270 => 3,
                        _ => 0,
                    };
                    let adapter: IDXGIAdapter = adapter.cast().map_err(|e: windows::core::Error| e.to_string())?;
                    let mut device = None;
                    let mut context = None;
                    D3D11CreateDevice(
                        &adapter,
                        D3D_DRIVER_TYPE_UNKNOWN,
                        HMODULE::default(),
                        D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                        None,
                        D3D11_SDK_VERSION,
                        Some(&mut device),
                        None,
                        Some(&mut context),
                    )
                    .map_err(|e| format!("no GPU device: {e}"))?;
                    let (device, context) = (device.ok_or("no GPU device")?, context.ok_or("no GPU context")?);
                    let output1: IDXGIOutput1 = output.cast().map_err(|e: windows::core::Error| e.to_string())?;
                    let duplication = output1.DuplicateOutput(&device).map_err(|e| format!("cannot duplicate the output: {e}"))?;
                    let area = description.DesktopCoordinates;
                    return Ok(Self {
                        device,
                        context,
                        duplication,
                        staging: None,
                        held: None,
                        first: true,
                        turns,
                        width: (area.right - area.left).max(0) as u32,
                        height: (area.bottom - area.top).max(0) as u32,
                        origin: (area.left, area.top),
                    });
                }
            }
        }
        Err("the monitor was not found on any graphics adapter".into())
    }

    fn release(&mut self) {
        if self.held.take().is_some() {
            // SAFETY: a frame is held, so releasing it is valid.
            unsafe {
                let _ = self.duplication.ReleaseFrame();
            }
        }
    }

    /// Waits up to `wait` for the desktop to change.
    pub fn wait(&mut self, wait: Duration) -> Result<Waited, crate::error::LinkError> {
        self.release();
        let mut info = DXGI_OUTDUPL_FRAME_INFO::default();
        let mut resource: Option<IDXGIResource> = None;
        // SAFETY: `info` and `resource` outlive the call; a frame that was acquired is released
        // here or by the next wait or copy.
        unsafe {
            match self.duplication.AcquireNextFrame(wait.as_millis().min(u32::MAX as u128) as u32, &mut info, &mut resource) {
                Ok(()) => {}
                Err(e) if e.code() == DXGI_ERROR_WAIT_TIMEOUT => return Ok(Waited::Idle),
                Err(e) => return Err(e.to_string().into()),
            }
            let first = std::mem::replace(&mut self.first, false);
            match resource {
                Some(resource) if info.LastPresentTime != 0 || first => {
                    self.held = Some((resource, info.TotalMetadataBufferSize));
                    Ok(Waited::Picture)
                }
                _ => {
                    let _ = self.duplication.ReleaseFrame();
                    if info.LastPresentTime != 0 { Err("the frame has no picture".into()) } else { Ok(Waited::PointerOnly) }
                }
            }
        }
    }

    /// Copies the picture the last wait found into `dst` (BGRA, rows top-down), only the parts
    /// that changed unless `whole` (or the size changed), and releases the frame. Returns the
    /// picture's size and the rows that were copied.
    pub fn copy_picture(&mut self, dst: &mut Vec<u8>, whole: bool) -> Result<(u32, u32, Range<u32>), crate::error::LinkError> {
        // SAFETY: see read.
        let result = unsafe { self.read(dst, whole) };
        self.release();
        result
    }

    /// The changed areas of the held frame: what was redrawn, and where things were moved to.
    /// None when the list cannot be had, and everything has to be copied.
    ///
    /// # Safety
    /// The caller holds a frame acquired from the duplication, whose frame info reported metadata_size.
    unsafe fn changed_areas(&self, metadata_size: u32) -> Option<Vec<RECT>> {
        if metadata_size == 0 {
            return None;
        }
        // SAFETY: the buffers are sized in bytes as the calls expect and outlive them.
        unsafe {
            let mut needed = 0u32;
            let mut moves = vec![DXGI_OUTDUPL_MOVE_RECT::default(); metadata_size as usize / size_of::<DXGI_OUTDUPL_MOVE_RECT>() + 1];
            let bytes = (moves.len() * size_of::<DXGI_OUTDUPL_MOVE_RECT>()) as u32;
            self.duplication.GetFrameMoveRects(bytes, moves.as_mut_ptr(), &mut needed).ok()?;
            moves.truncate(needed as usize / size_of::<DXGI_OUTDUPL_MOVE_RECT>());
            let mut dirty = vec![RECT::default(); metadata_size as usize / size_of::<RECT>() + 1];
            let bytes = (dirty.len() * size_of::<RECT>()) as u32;
            self.duplication.GetFrameDirtyRects(bytes, dirty.as_mut_ptr(), &mut needed).ok()?;
            dirty.truncate(needed as usize / size_of::<RECT>());
            // A moved area is copied whole from the new picture, which already shows it moved.
            dirty.extend(moves.iter().map(|m| m.DestinationRect));
            Some(dirty)
        }
    }

    /// Copies the held texture into a CPU-readable one and from there into `dst`.
    ///
    /// # Safety
    /// Called on the capture thread, which alone uses this device context.
    unsafe fn read(&mut self, dst: &mut Vec<u8>, whole: bool) -> Result<(u32, u32, Range<u32>), crate::error::LinkError> {
        // SAFETY: all COM calls below are on interfaces this struct owns; the mapped memory is
        // only read while it is mapped, within the rows and pitch it reports.
        unsafe {
            let (resource, metadata_size) = self.held.as_ref().ok_or("no frame is held")?;
            let texture: ID3D11Texture2D = resource.cast().map_err(crate::error::LinkError::other)?;
            let mut desc = D3D11_TEXTURE2D_DESC::default();
            texture.GetDesc(&mut desc);
            let (width, height) = (desc.Width, desc.Height);
            if width == 0 || height == 0 {
                return Err("the picture is empty".into());
            }
            let reuse = matches!(&self.staging, Some((_, w, h)) if *w == width && *h == height);
            if !reuse {
                desc.BindFlags = 0;
                desc.MiscFlags = 0;
                desc.Usage = D3D11_USAGE_STAGING;
                desc.CPUAccessFlags = D3D11_CPU_ACCESS_READ.0 as u32;
                let mut staging = None;
                self.device.CreateTexture2D(&desc, None, Some(&mut staging)).map_err(crate::error::LinkError::other)?;
                self.staging = Some((staging.ok_or("no staging texture")?, width, height));
            }
            let row_bytes = width as usize * 4;
            let size = row_bytes * height as usize;
            // A rotated monitor's changed areas are in the unrotated picture; it is copied whole.
            let areas = if whole || self.turns != 0 || dst.len() != size { None } else { self.changed_areas(*metadata_size) };
            let staging = &self.staging.as_ref().ok_or("no staging texture")?.0;
            let (from, to): (ID3D11Resource, ID3D11Resource) = (texture.cast().map_err(crate::error::LinkError::other)?, staging.cast().map_err(crate::error::LinkError::other)?);
            self.context.CopyResource(&to, &from);
            let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
            self.context.Map(&to, 0, D3D11_MAP_READ, 0, Some(&mut mapped)).map_err(crate::error::LinkError::other)?;
            let pitch = mapped.RowPitch as usize;
            if self.turns != 0 {
                let picture = std::slice::from_raw_parts(mapped.pData as *const u8, pitch * (height as usize - 1) + row_bytes);
                let (width, height) = super::rotate_into(picture, pitch, width as usize, height as usize, self.turns, dst);
                self.context.Unmap(&to, 0);
                (self.width, self.height) = (width, height);
                return Ok((width, height, 0..height));
            }
            let source = |y: usize, x: usize, len: usize| std::slice::from_raw_parts((mapped.pData as *const u8).add(y * pitch + x * 4), len);
            let rows = match areas {
                None => {
                    dst.resize(size, 0);
                    for (y, out) in dst.chunks_exact_mut(row_bytes).enumerate() {
                        out.copy_from_slice(source(y, 0, row_bytes));
                    }
                    0..height
                }
                Some(areas) => {
                    let mut rows: Option<Range<u32>> = None;
                    for area in areas {
                        let (left, right) = (area.left.clamp(0, width as i32) as usize, area.right.clamp(0, width as i32) as usize);
                        let (top, bottom) = (area.top.clamp(0, height as i32) as u32, area.bottom.clamp(0, height as i32) as u32);
                        if left >= right || top >= bottom {
                            continue;
                        }
                        for y in top as usize..bottom as usize {
                            let at = y * row_bytes + left * 4;
                            dst[at..at + (right - left) * 4].copy_from_slice(source(y, left, (right - left) * 4));
                        }
                        rows = Some(rows.map_or(top..bottom, |r| r.start.min(top)..r.end.max(bottom)));
                    }
                    rows.unwrap_or(0..0)
                }
            };
            self.context.Unmap(&to, 0);
            self.width = width;
            self.height = height;
            Ok((width, height, rows))
        }
    }
}

impl Drop for Duplication {
    fn drop(&mut self) {
        self.release();
    }
}

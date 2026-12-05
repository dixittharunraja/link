// Turns a captured BGRA picture into I420, what the H.264 encoders take, using every core for big screens.

use super::*;

/// A picture in the colour format the H.264 encoder takes (planar YUV 4:2:0), made from BGRA pixels.
/// The coefficients are the same BT.601 ones the encoder crate's own converter uses, so colours do not
/// change; this one works on whole rows with integers, split over a few threads that are kept for the
/// whole session, which is several times faster on a full HD picture, and reuses its buffers from one
/// frame to the next, so only the rows that changed need converting again.
#[derive(Default)]
pub struct I420 {
    width: usize,
    height: usize,
    y: Vec<u8>,
    u: Vec<u8>,
    v: Vec<u8>,
    pool: Option<pool::Pool>,
}

/// Below this many pairs of rows a conversion is done on the calling thread: handing it out costs
/// more than it saves.
const PARALLEL_PAIRS: usize = 64;

impl I420 {
    /// Fills this picture from a BGRA one of `stride` bytes a row, of which the first `width` x
    /// `height` pixels are used. Both sizes must be even. `rows` names the only rows that changed
    /// since the last fill, which is honoured when the size is the same as then.
    pub fn fill(&mut self, bgra: &[u8], stride: usize, width: usize, height: usize, rows: Option<Range<usize>>) {
        debug_assert!(width.is_multiple_of(2) && height.is_multiple_of(2) && stride >= width * 4 && bgra.len() >= stride * (height - 1) + width * 4);
        let same_size = self.width == width && self.height == height && !self.y.is_empty();
        self.width = width;
        self.height = height;
        let half = width / 2;
        self.y.resize(width * height, 0);
        self.u.resize(half * (height / 2), 0);
        self.v.resize(half * (height / 2), 0);

        let all_pairs = height / 2;
        let pairs = match rows {
            Some(rows) if same_size => (rows.start / 2).min(all_pairs)..rows.end.div_ceil(2).min(all_pairs),
            _ => 0..all_pairs,
        };
        if pairs.is_empty() {
            return;
        }
        let count = pairs.len();
        let threads = if count < PARALLEL_PAIRS { 1 } else { std::thread::available_parallelism().map_or(1, |n| n.get()).clamp(1, 4) };
        if threads > 1 && self.pool.is_none() {
            self.pool = Some(pool::Pool::new(threads - 1));
        }
        let pairs_per_band = count.div_ceil(threads).max(1);
        let y = &mut self.y[pairs.start * 2 * width..pairs.end * 2 * width];
        let u = &mut self.u[pairs.start * half..pairs.end * half];
        let v = &mut self.v[pairs.start * half..pairs.end * half];
        let source = &bgra[pairs.start * 2 * stride..];
        let bands = y
            .chunks_mut(2 * width * pairs_per_band)
            .zip(u.chunks_mut(half * pairs_per_band))
            .zip(v.chunks_mut(half * pairs_per_band))
            .enumerate()
            .map(|(i, ((y, u), v))| {
                let start = (i * pairs_per_band * 2 * stride).min(source.len());
                pool::Band { bgra: &source[start..], stride, width, y, u, v }
            });
        match self.pool.as_ref() {
            Some(pool) if threads > 1 => pool.run(bands),
            _ => bands.for_each(pool::Band::convert),
        }
    }
}

/// Worker threads for the colour conversion, started with the first frame and ended when the
/// picture that owns them is dropped, so no threads are started per frame.
mod pool {
    use std::panic::{catch_unwind, AssertUnwindSafe};
    use std::sync::mpsc;

    /// A run of pairs of rows to convert.
    pub struct Band<'a> {
        pub bgra: &'a [u8],
        pub stride: usize,
        pub width: usize,
        pub y: &'a mut [u8],
        pub u: &'a mut [u8],
        pub v: &'a mut [u8],
    }

    impl Band<'_> {
        pub fn convert(self) {
            super::convert_band(self.bgra, self.stride, self.width, self.y, self.u, self.v);
        }
    }

    /// A band with its lifetime erased, to cross into a worker thread.
    struct Job {
        band: Band<'static>,
    }

    // SAFETY: a job only exists while `Pool::run` is blocked waiting for it to finish, so the memory
    // its band points into stays borrowed (and untouched by anyone else) for as long as it is used.
    unsafe impl Send for Job {}

    pub struct Pool {
        workers: Vec<mpsc::Sender<Job>>,
        done: mpsc::Receiver<()>,
    }

    impl Pool {
        pub fn new(workers: usize) -> Self {
            let (done_tx, done) = mpsc::channel();
            let workers = (0..workers)
                .filter_map(|i| {
                    let (tx, rx) = mpsc::channel::<Job>();
                    let done = done_tx.clone();
                    std::thread::Builder::new()
                        .name(format!("screen-convert-{i}"))
                        .spawn(move || {
                            while let Ok(job) = rx.recv() {
                                // Finished is reported even if the conversion panicked, or the
                                // frame waiting for it would wait forever.
                                let _ = catch_unwind(AssertUnwindSafe(|| job.band.convert()));
                                if done.send(()).is_err() {
                                    break;
                                }
                            }
                        })
                        .ok()
                        .map(|_| tx)
                })
                .collect();
            Self { workers, done }
        }

        /// Converts every band, the last one on this thread, and returns when all are done.
        pub fn run<'a>(&self, bands: impl Iterator<Item = Band<'a>>) {
            let mut bands = bands.peekable();
            let mut handed_out = 0;
            let mut workers = self.workers.iter();
            while let Some(band) = bands.next() {
                let worker = if bands.peek().is_some() { workers.next() } else { None };
                let Some(worker) = worker else {
                    band.convert();
                    continue;
                };
                // SAFETY: the band is used only until this function has collected every `done`
                // below, and its borrow lasts at least that long.
                let job = Job { band: unsafe { std::mem::transmute::<Band<'a>, Band<'static>>(band) } };
                match worker.send(job) {
                    Ok(()) => handed_out += 1,
                    // The worker is gone; the job comes back with the error and is done here.
                    Err(mpsc::SendError(job)) => job.band.convert(),
                }
            }
            for _ in 0..handed_out {
                if self.done.recv().is_err() {
                    break;
                }
            }
        }
    }
}

/// Converts whole pairs of rows: the luma of every pixel, and the chroma of every 2x2 block.
fn convert_band(bgra: &[u8], stride: usize, width: usize, y: &mut [u8], u: &mut [u8], v: &mut [u8]) {
    let half = width / 2;
    for (pair, (u_row, v_row)) in u.chunks_exact_mut(half).zip(v.chunks_exact_mut(half)).enumerate() {
        let top = &bgra[pair * 2 * stride..][..width * 4];
        let bottom = &bgra[(pair * 2 + 1) * stride..][..width * 4];
        let (y_top, y_bottom) = y[pair * 2 * width..][..2 * width].split_at_mut(width);
        for x in 0..width {
            y_top[x] = luma(&top[x * 4..]);
            y_bottom[x] = luma(&bottom[x * 4..]);
        }
        for x in 0..half {
            let block = [&top[x * 8..], &top[x * 8 + 4..], &bottom[x * 8..], &bottom[x * 8 + 4..]];
            let (mut r, mut g, mut b) = (0i32, 0i32, 0i32);
            for p in block {
                b += p[0] as i32;
                g += p[1] as i32;
                r += p[2] as i32;
            }
            u_row[x] = (((-38 * r - 74 * g + 112 * b) >> 10) + 128) as u8;
            v_row[x] = (((112 * r - 94 * g - 18 * b) >> 10) + 128) as u8;
        }
    }
}

#[inline]
fn luma(p: &[u8]) -> u8 {
    (((66 * p[2] as i32 + 129 * p[1] as i32 + 25 * p[0] as i32) >> 8) + 16) as u8
}

impl openh264::formats::YUVSource for I420 {
    fn dimensions(&self) -> (usize, usize) {
        (self.width, self.height)
    }
    fn strides(&self) -> (usize, usize, usize) {
        (self.width, self.width / 2, self.width / 2)
    }
    fn y(&self) -> &[u8] {
        &self.y
    }
    fn u(&self) -> &[u8] {
        &self.u
    }
    fn v(&self) -> &[u8] {
        &self.v
    }
}

#[cfg(test)]
mod i420_tests {
    use super::*;
    use openh264::formats::{RgbaSliceU8, YUVBuffer, YUVSource};

    fn to_bgra(rgba: &[u8]) -> Vec<u8> {
        rgba.as_chunks::<4>().0.iter().flat_map(|p| [p[2], p[1], p[0], p[3]]).collect()
    }

    fn assert_close(mine: &I420, reference: &YUVBuffer) {
        for (name, a, b) in [("y", mine.y(), reference.y()), ("u", mine.u(), reference.u()), ("v", mine.v(), reference.v())] {
            let worst = a.iter().zip(b).map(|(a, b)| (*a as i32 - *b as i32).abs()).max().unwrap_or(0);
            assert!(worst <= 2, "{name} differs by {worst}");
        }
    }

    #[test]
    fn it_matches_the_encoder_crates_own_conversion_within_rounding() {
        // Tall enough to be split over the worker threads.
        let (w, h) = (64usize, 480usize);
        let rgba: Vec<u8> = (0..w * h * 4).map(|i| ((i * 37 + i / 7) % 256) as u8).collect();
        let reference = YUVBuffer::from_rgba8_source(RgbaSliceU8::new(&rgba, (w, h)));
        let mut mine = I420::default();
        mine.fill(&to_bgra(&rgba), w * 4, w, h, None);
        assert_close(&mine, &reference);
    }

    #[test]
    fn only_the_changed_rows_are_converted_again_and_the_result_is_the_same() {
        let (w, h) = (32usize, 200usize);
        let first: Vec<u8> = (0..w * h * 4).map(|i| (i % 251) as u8).collect();
        let mut second = first.clone();
        for byte in &mut second[w * 4 * 101..w * 4 * 107] {
            *byte = byte.wrapping_add(90);
        }
        let mut mine = I420::default();
        mine.fill(&to_bgra(&first), w * 4, w, h, None);
        mine.fill(&to_bgra(&second), w * 4, w, h, Some(101..107));
        assert_close(&mine, &YUVBuffer::from_rgba8_source(RgbaSliceU8::new(&second, (w, h))));
    }

    #[test]
    fn a_wider_source_row_is_cropped_to_the_even_width() {
        // A 33-pixel-wide picture is encoded as 32 pixels by skipping its last column.
        let (w, h) = (33usize, 8usize);
        let rgba: Vec<u8> = (0..w * h * 4).map(|i| (i * 13 % 256) as u8).collect();
        let cropped: Vec<u8> = rgba.chunks_exact(w * 4).flat_map(|row| row[..32 * 4].to_vec()).collect();
        let mut mine = I420::default();
        mine.fill(&to_bgra(&rgba), w * 4, 32, h, None);
        assert_close(&mine, &YUVBuffer::from_rgba8_source(RgbaSliceU8::new(&cropped, (32, h))));
    }
}

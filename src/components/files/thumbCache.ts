// Thumbnails come from the browsed device's own `thumbnail` action (fsThumbnail): a ~256 px JPEG
// made on that device (a phone's LinkFsServer, or a PC's fs_server.rs) and cached on disk here by
// path, size and mtime, instead of the whole original. Only formats the action does not convert
// (ICO, AVIF) are fetched whole over the streaming HTTP server and shrunk here. Both use the bulk
// connection, so previews never delay a directory listing. Fetches are capped by
// THUMB_MAX_CONCURRENT and also cached in memory.
const THUMB_MAX_CONCURRENT = 4;
export const THUMB_CACHE_LIMIT = 400;
// Longest edge of the stored preview; cells are 130x70 CSS px, so this stays sharp on hi-dpi.
const THUMB_PX = 320;

// Insertion-ordered, so the first key is the oldest. Values are object URLs rather than data
// URLs, which would keep large base64 strings on the JS heap.
export const thumbCache = new Map<string, string>();

export function evictOldestThumb() {
  const oldest = thumbCache.keys().next().value;
  if (oldest === undefined) return;
  const url = thumbCache.get(oldest);
  thumbCache.delete(oldest);
  // Object URLs keep their blob alive until revoked.
  if (url) URL.revokeObjectURL(url);
}

/**
 * Decodes the fetched image once, redraws it at thumbnail size, and keeps only that.
 *
 * Shrinking the original with CSS would make the browser hold the full-resolution bitmap (~48MB
 * for a 12MP photo) and resample it on every paint, which makes grid scrolling stutter.
 *
 * Falls back to the full-size blob if decoding fails.
 */
export async function buildThumbObjectUrl(blob: Blob): Promise<string> {
  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(blob);
    const scale = Math.min(1, THUMB_PX / Math.max(bitmap.width, bitmap.height));
    if (scale === 1) return URL.createObjectURL(blob);

    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return URL.createObjectURL(blob);
    ctx.drawImage(bitmap, 0, 0, w, h);

    const small = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', 0.82)
    );

    // Releases the GPU-backed store now rather than at GC; one canvas is created per thumbnail.
    canvas.width = 0;
    canvas.height = 0;

    return small ? URL.createObjectURL(small) : URL.createObjectURL(blob);
  } catch {
    return URL.createObjectURL(blob);
  } finally {
    bitmap?.close();
  }
}

/**
 * Admission control for thumbnail fetches: newest-first, and abandoned requests are dropped.
 *
 * Scrolling a big folder enqueues a waiter per image, and leaving it does not remove them.
 * Waiters therefore report whether they are still wanted, so stale ones are discarded instead of
 * getting a slot, and the queue is LIFO because the most recent request is the one most likely
 * to be on screen.
 */
interface ThumbWaiter {
  settle: (granted: boolean) => void;
  isStale: () => boolean;
}

let thumbActive = 0;
const thumbQueue: ThumbWaiter[] = [];

/** Resolves true if a slot was granted (caller must release it), false if no longer wanted. */
export function acquireThumbSlot(isStale: () => boolean): Promise<boolean> {
  if (thumbActive < THUMB_MAX_CONCURRENT) {
    thumbActive++;
    return Promise.resolve(true);
  }
  return new Promise<boolean>((settle) => thumbQueue.push({ settle, isStale }));
}

export function releaseThumbSlot() {
  while (thumbQueue.length > 0) {
    const next = thumbQueue.pop()!;
    if (next.isStale()) {
      // Settle so the awaiting effect unwinds, but do not spend the slot on it.
      next.settle(false);
      continue;
    }
    // Hand the slot straight over rather than decrementing and re-incrementing.
    next.settle(true);
    return;
  }
  thumbActive--;
}

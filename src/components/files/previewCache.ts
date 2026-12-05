import { DEVICE_DECODE_RE, DEVICE_THUMB_RE } from './fileTypes';
import { link as linkApi } from '../../bridge/link';


// The viewer shows a screen-sized JPEG made by the device, not the original: about 100 KB instead
// of several MB per photo. The original is fetched only on "Full quality". Previews are held in
// memory only (a handful, newest last) and never written to disk.
const PREVIEW_SIDE = 1280;
const PREVIEW_CACHE_LIMIT = 8;
// Files this small are about as cheap to stream as to re-encode, so they are shown as they are.
const PREVIEW_MIN_BYTES = 400 * 1024;
// Animated, so a still preview would lose the animation.
const ANIMATED_RE = /\.gif$/i;

const previewCache = new Map<string, string>();
const previewInflight = new Map<string, Promise<string>>();

export function wantsPreview(item: { name: string; size: number }): boolean {
  if (DEVICE_DECODE_RE.test(item.name)) return true;
  return DEVICE_THUMB_RE.test(item.name) && !ANIMATED_RE.test(item.name) && item.size > PREVIEW_MIN_BYTES;
}

/** The cache key for a file's thumbnail or preview: a changed size or mtime means a new image. */
export function previewKey(deviceId: string, item: { path: string; size: number; mtime?: number }): string {
  return `${deviceId}:${item.path}:${item.size}:${item.mtime ?? 0}`;
}

/** The phone's "Full quality": the device re-encodes the photo this large, since the phone's page cannot read
 *  the original through the loopback stream (see LinkRemoteThumbnails.java). More than any screen shows. */
export const FULL_SIDE = 4096;

/** The preview's object URL, from memory when it is there, otherwise asked of the device once even
 *  if the viewer and the prefetch both want it. `side` is the longest edge asked for. */
export function fetchPreview(deviceId: string, item: { path: string; size: number; mtime?: number }, side = PREVIEW_SIDE): Promise<string> {
  const key = `${previewKey(deviceId, item)}:${side}`;
  const cached = previewCache.get(key);
  if (cached) return Promise.resolve(cached);
  const pending = previewInflight.get(key);
  if (pending) return pending;
  const request = (async () => {
    try {
      const dataUrl = await linkApi.fsThumbnail(deviceId, item.path, item.size, item.mtime ?? 0, side);
      const url = URL.createObjectURL(await (await fetch(dataUrl)).blob());
      if (previewCache.size >= PREVIEW_CACHE_LIMIT) {
        const oldest = previewCache.keys().next().value;
        if (oldest !== undefined) {
          const old = previewCache.get(oldest);
          previewCache.delete(oldest);
          if (old) URL.revokeObjectURL(old);
        }
      }
      previewCache.set(key, url);
      return url;
    } finally {
      previewInflight.delete(key);
    }
  })();
  previewInflight.set(key, request);
  return request;
}

/** True when the browser says the user wants less data (Data Saver) or the link is slow. */
export function dataIsPrecious(): boolean {
  const conn = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  return !!conn && (conn.saveData === true || /(^|-)2g$/.test(conn.effectiveType || ''));
}

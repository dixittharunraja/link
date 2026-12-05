import React, { useEffect, useRef, useState } from 'react';
import { DEVICE_THUMB_RE, IMAGE_RE, type FsEntry } from './fileTypes';
import { previewKey } from './previewCache';
import { THUMB_CACHE_LIMIT, acquireThumbSlot, buildThumbObjectUrl, evictOldestThumb, releaseThumbSlot, thumbCache } from './thumbCache';
import { link as linkApi } from '../../bridge/link';
import './files.css';


const FileThumbnail: React.FC<{ deviceId: string; item: FsEntry }> = React.memo(({ deviceId, item }) => {
  const deviceThumb = DEVICE_THUMB_RE.test(item.name);
  const isImage = deviceThumb || IMAGE_RE.test(item.name);
  const cacheKey = previewKey(deviceId, item);
  // Seeded from the cache so a revisit paints on the first frame without a request.
  const [src, setSrc] = useState<string | null>(() => thumbCache.get(cacheKey) || null);
  const [loading, setLoading] = useState(false);
  const [visible, setVisible] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isImage || src || !containerRef.current) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries[0].isIntersecting) {
        setVisible(true);
        observer.disconnect();
      }
    }, { rootMargin: '200px' });
    observer.observe(containerRef.current);
    return () => observer.disconnect();
  }, [isImage, src]);

  useEffect(() => {
    if (!visible || !isImage || src || !linkApi) return;

    let active = true;
    let slotHeld = false;
    setLoading(true);

    void (async () => {
      try {
        // Unmounting (leaving the folder) marks this request stale so it drops out of the queue.
        const granted = await acquireThumbSlot(() => !active);
        if (!granted) return;
        slotHeld = true;
        if (!active) return;

        // Another cell may have fetched the same file while this one waited.
        const cached = thumbCache.get(cacheKey);
        if (cached) {
          setSrc(cached);
          return;
        }

        let objectUrl: string;
        if (deviceThumb) {
          // Already thumbnail-sized: no decode and redraw here.
          const dataUrl = await linkApi.fsThumbnail(deviceId, item.path, item.size, item.mtime ?? 0);
          if (!active) return;
          objectUrl = URL.createObjectURL(await (await fetch(dataUrl)).blob());
        } else {
          const streamUrl = await linkApi.fsGetStreamUrl(deviceId, item.path);
          if (!active) return;
          if (!streamUrl) throw new Error('Streaming is not available for this device');

          const resp = await fetch(streamUrl);
          if (!resp.ok) throw new Error(`Fetch failed: ${resp.status}`);
          const blob = await resp.blob();
          if (!active) return;
          objectUrl = await buildThumbObjectUrl(blob);
        }

        // Unmounted during decode: revoke the new URL so it does not leak.
        if (!active) {
          URL.revokeObjectURL(objectUrl);
          return;
        }

        // Another cell may have finished first while this one decoded.
        const raced = thumbCache.get(cacheKey);
        if (raced) {
          URL.revokeObjectURL(objectUrl);
          setSrc(raced);
          return;
        }

        if (thumbCache.size >= THUMB_CACHE_LIMIT) evictOldestThumb();
        thumbCache.set(cacheKey, objectUrl);
        setSrc(objectUrl);
      } catch {
        // A failed preview is not reported; the cell stays without a thumbnail.
      } finally {
        if (slotHeld) releaseThumbSlot();
        if (active) setLoading(false);
      }
    })();

    return () => {
      active = false;
    };
  }, [deviceId, item.path, item.size, item.mtime, isImage, deviceThumb, visible, src, cacheKey]);

  if (!isImage) {
    return (
      <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" width="32" height="32" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="fxf-muted-icon">
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
        <polyline points="14 2 14 8 20 8"/>
      </svg>
    );
  }

  // A single container in every state, so the IntersectionObserver target stays on screen.
  return (
    <div ref={containerRef} className="fxf-thumb">
      {src ? (
        <img src={src} alt="" loading="lazy" decoding="async" className="fxf-thumb-img" />
      ) : loading ? (
        <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="spin">
          <line x1="12" y1="2" x2="12" y2="6" />
          <line x1="12" y1="18" x2="12" y2="22" />
          <line x1="4.93" y1="4.93" x2="7.76" y2="7.76" />
          <line x1="16.24" y1="16.24" x2="19.07" y2="19.07" />
          <line x1="2" y1="12" x2="6" y2="12" />
          <line x1="18" y1="12" x2="22" y2="12" />
          <line x1="6.34" y1="17.66" x2="8.46" y2="15.54" />
          <line x1="15.54" y1="8.46" x2="17.66" y2="6.34" />
        </svg>
      ) : null}
    </div>
  );
});
FileThumbnail.displayName = 'FileThumbnail';

export default FileThumbnail;

import React, { useEffect, useRef, useState } from 'react';
import type { RecentPhoto } from '../../types/link';
import { formatBytes, t } from '../../i18n';
import { link } from '../../bridge/link';
import './photos.css';

const MAX_CONCURRENT_THUMBNAILS = 3;
const MAX_CACHED_THUMBNAILS = 300;

// Thumbnails already fetched this session, so scrolling back (or reopening the panel) costs nothing.
const thumbnailCache = new Map<string, string>();

// At most a few thumbnail requests at a time, so a long strip does not flood the phone.
let running = 0;
const waiting: Array<() => void> = [];
function limited<T>(task: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const run = () => {
      running++;
      task()
        .then(resolve, reject)
        .finally(() => {
          running--;
          waiting.shift()?.();
        });
    };
    if (running < MAX_CONCURRENT_THUMBNAILS) run();
    else waiting.push(run);
  });
}

function remember(key: string, url: string): void {
  if (thumbnailCache.size >= MAX_CACHED_THUMBNAILS) {
    const oldest = thumbnailCache.keys().next().value;
    if (oldest !== undefined) thumbnailCache.delete(oldest);
  }
  thumbnailCache.set(key, url);
}

interface PhotoTileProps {
  deviceId: string;
  photo: RecentPhoto;
  onOpen: (photo: RecentPhoto) => void;
  onSave: (photo: RecentPhoto) => void;
  onCopy: (photo: RecentPhoto) => void;
}

/** One photo in the strip: its thumbnail (fetched once on screen), name, size, and Save and Copy. */
const PhotoTile: React.FC<PhotoTileProps> = ({ deviceId, photo, onOpen, onSave, onCopy }) => {
  const key = `${deviceId}|${photo.path}|${photo.modified}`;
  const [src, setSrc] = useState<string | null>(thumbnailCache.get(key) ?? null);
  const [failed, setFailed] = useState(false);
  const tileRef = useRef<HTMLDivElement | null>(null);

  // Fetch the thumbnail only once the tile is (nearly) on screen.
  useEffect(() => {
    const getThumbnail = link.getPhotoThumbnail.bind(link);
    if (src || failed || !getThumbnail) return;
    const node = tileRef.current;
    if (!node) return;
    let cancelled = false;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        observer.disconnect();
        limited(() => getThumbnail(deviceId, photo.path, photo.size, photo.modified))
          .then((url) => {
            remember(key, url);
            if (!cancelled) setSrc(url);
          })
          .catch(() => {
            if (!cancelled) setFailed(true);
          });
      },
      { rootMargin: '0px 240px 0px 240px' },
    );
    observer.observe(node);
    return () => {
      cancelled = true;
      observer.disconnect();
    };
  }, [src, failed, key, deviceId, photo.path, photo.size, photo.modified]);

  return (
    <div ref={tileRef} className="conn-photo-tile">
      <button
        type="button"
        className="btn-reset conn-photo-thumb"
        onClick={() => onOpen(photo)}
        title={t('devices.photos.open', { name: photo.name })}
        aria-label={t('devices.photos.open', { name: photo.name })}
      >
        {src ? (
          <img src={src} alt="" draggable={false} className="conn-photo-img" />
        ) : failed ? (
          t('devices.photos.noPreview')
        ) : (
          <span aria-hidden="true">…</span>
        )}
      </button>
      <div className="conn-photo-name" title={photo.name}>
        {photo.name}
      </div>
      <div className="conn-photo-size">{formatBytes(photo.size)}</div>
      <div className="conn-photo-actions">
        <button
          type="button"
          className="conn-photo-action"
          onClick={() => onSave(photo)}
          title={t('devices.photos.saveTitle')}
          aria-label={t('devices.photos.saveNamed', { name: photo.name })}
        >
          {t('common.save')}
        </button>
        <button
          type="button"
          className="conn-photo-action"
          onClick={() => onCopy(photo)}
          title={t('devices.photos.copyTitle')}
          aria-label={t('devices.photos.copyNamed', { name: photo.name })}
        >
          {t('devices.locate.copy')}
        </button>
      </div>
    </div>
  );
};

export default PhotoTile;

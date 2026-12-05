import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { RecentPhoto } from '../types/link';
import { errorMessage } from '../utils/errors';
import { t } from '../i18n';
import Spinner from './shared/Spinner';
import PhotoTile from './connections/PhotoTile';
import ImageViewer from './files/ImageViewer';
import { useImageViewer, type ViewableImage } from './files/useImageViewer';
import { link } from '../bridge/link';
import { DEVICE_DECODE_RE } from './files/fileTypes';

// The newest photos on a paired phone, pulled on demand: the list comes first, then a small thumbnail for each photo that
// scrolls into view. Nothing is synced or stored on this PC. A photo opens in Link's viewer (a screen-sized preview, the
// original only on "Full quality"); its full file is fetched only when it is saved or copied. (Dragging a photo out into another app is not possible from this window, so each photo has Save, Copy and Open.)

const PAGE_SIZE = 30;
// How long a status line ("Saved …") stays before it clears.
const STATUS_MS = 4000;

function reasonOf(err: unknown): string {
  const text = errorMessage(err, t('common.errorTitle'));
  if (/permission denied|fileaccess/i.test(text)) return t('devices.photos.noFileAccess');
  return text;
}

/** Thrown when this build cannot do what a button asks, so the status says so rather than claiming success. */
function unavailable(): Error {
  return new Error(t('devices.photos.unavailable'));
}

const Chevron: React.FC<{ open: boolean }> = ({ open }) => (
  <svg
    viewBox="0 0 24 24"
    width="14"
    height="14"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={`conn-photos-chevron${open ? ' conn-photos-chevron-open' : ''}`}
    aria-hidden="true"
  >
    <polyline points="9 6 15 12 9 18" />
  </svg>
);

interface RecentPhotosProps {
  deviceId: string;
}

const RecentPhotos: React.FC<RecentPhotosProps> = ({ deviceId }) => {
  const [photos, setPhotos] = useState<RecentPhoto[]>([]);
  // "Load more" pages from the oldest photo shown; read through a ref so `load` keeps one identity and the
  // first-load effect does not run again every time a page arrives.
  const photosRef = useRef(photos);
  useEffect(() => { photosRef.current = photos; }, [photos]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  // Collapsed until opened, so the panel stays short and nothing is fetched from the phone unless wanted.
  const [expanded, setExpanded] = useState(false);
  const statusTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const say = useCallback((message: string) => {
    setStatus(message);
    if (statusTimer.current) clearTimeout(statusTimer.current);
    statusTimer.current = setTimeout(() => setStatus(null), STATUS_MS);
  }, []);

  useEffect(
    () => () => {
      if (statusTimer.current) clearTimeout(statusTimer.current);
    },
    [],
  );

  const load = useCallback(
    async (more: boolean) => {
      const api = link;
      if (!api.supports('recentPhotos')) return;
      setLoading(true);
      setError(null);
      try {
        const shown = photosRef.current;
        const before = more && shown.length > 0 ? shown[shown.length - 1].modified : undefined;
        const page: RecentPhoto[] = await api.getRecentPhotos(deviceId, PAGE_SIZE, before);
        setPhotos((prev) => (more ? [...prev, ...page.filter((p) => !prev.some((q) => q.path === p.path))] : page));
        setHasMore(page.length >= PAGE_SIZE);
      } catch (err) {
        setError(reasonOf(err));
        if (!more) setPhotos([]);
        setHasMore(false);
      } finally {
        setLoading(false);
      }
    },
    [deviceId],
  );

  // First load when the strip is opened (or the device changes while it is open).
  useEffect(() => {
    if (!expanded) return;
    setPhotos([]);
    void load(false);
  }, [expanded, load]);

  // The viewer steps through the photos in the strip, in the order shown.
  const viewables = useMemo<ViewableImage[]>(
    () => photos.map((p) => ({ name: p.name, path: p.path, size: p.size, mtime: p.modified })),
    [photos],
  );
  const viewablesRef = useRef(viewables);
  useEffect(() => { viewablesRef.current = viewables; }, [viewables]);
  const viewer = useImageViewer(deviceId, viewables, viewablesRef);
  const viewing = viewer.viewingItem;

  const view = (photo: RecentPhoto) => {
    const item = viewablesRef.current.find((v) => v.path === photo.path);
    if (item) viewer.openImage(item);
  };

  const save = async (photo: RecentPhoto) => {
    try {
      const api = link;
      if (!api.fsPickSavePath || !api.fsDownloadFile) throw unavailable();
      const target = await api.fsPickSavePath(photo.name);
      if (!target) return;
      say(t('devices.photos.saving', { name: photo.name }));
      await api.fsDownloadFile(deviceId, photo.path, target);
      say(t('devices.photos.saved', { name: photo.name }));
    } catch (err) {
      say(t('devices.photos.saveFailed', { name: photo.name, reason: reasonOf(err) }));
    }
  };

  const copy = async (photo: RecentPhoto) => {
    try {
      const api = link;
      if (!api.copyPhotoToClipboard) throw unavailable();
      say(t('devices.photos.copying', { name: photo.name }));
      await api.copyPhotoToClipboard(deviceId, photo.path);
      say(t('devices.photos.copied', { name: photo.name }));
    } catch (err) {
      say(t('devices.photos.copyFailed', { name: photo.name, reason: reasonOf(err) }));
    }
  };

  if (!link.supports('recentPhotos')) return null;

  const renderBody = () => {
    if (error) {
      return (
        <div role="alert" className="conn-photos-error">
          {t('devices.photos.loadFailed', { reason: error })}
        </div>
      );
    }
    if (photos.length === 0) {
      return loading ? <Spinner label={t('devices.photos.loading')} /> : <div className="conn-photos-empty">{t('devices.photos.empty')}</div>;
    }
    return (
      <div className="conn-photos-strip">
        {photos.map((photo) => (
          <PhotoTile key={photo.path} deviceId={deviceId} photo={photo} onOpen={view} onSave={save} onCopy={copy} />
        ))}
        {hasMore && (
          <button type="button" className="conn-photos-more" onClick={() => void load(true)} disabled={loading}>
            {loading ? t('common.loading') : t('devices.photos.more')}
          </button>
        )}
      </div>
    );
  };

  return (
    <div className="conn-photos">
      {viewing && (
        <ImageViewer
          url={viewer.viewingUrl}
          name={viewing.name}
          onClose={viewer.closeImage}
          onPrev={viewer.showPrevImage}
          onNext={viewer.showNextImage}
          hasMultiple={viewer.hasMultiple}
          onFullQuality={viewer.viewingIsPreview && !DEVICE_DECODE_RE.test(viewing.name) ? viewer.showFullQuality : undefined}
          failed={viewer.viewingFailed}
        />
      )}
      <div className="conn-photos-header">
        <button type="button" className="conn-photos-toggle" onClick={() => setExpanded((v) => !v)} aria-expanded={expanded}>
          <Chevron open={expanded} />
          <span>
            <span className="conn-photos-title">{t('devices.photos.title')}</span>
            <span className="conn-photos-subtitle">{t('devices.photos.subtitle')}</span>
          </span>
        </button>
        {expanded && (
          <button type="button" className="conn-photos-refresh" onClick={() => void load(false)} disabled={loading}>
            {loading ? t('common.loading') : t('devices.locate.refresh')}
          </button>
        )}
      </div>

      {expanded && renderBody()}

      <div aria-live="polite" className="conn-photos-status">{status}</div>
    </div>
  );
};

export default RecentPhotos;

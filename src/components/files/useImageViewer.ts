import { useCallback, useEffect, useMemo, useState, type RefObject } from 'react';
import { VIEWER_IMAGE_RE } from './fileTypes';
import { FULL_SIDE, dataIsPrecious, fetchPreview, wantsPreview } from './previewCache';
import { link as linkApi } from '../../bridge/link';

/** What the viewer needs of an image: a Files listing entry or a Recent photos entry. */
export interface ViewableImage {
  name: string;
  path: string;
  size: number;
  mtime?: number;
  isDirectory?: boolean;
}

const isViewable = (i: ViewableImage) => !i.isDirectory && VIEWER_IMAGE_RE.test(i.name);

/**
 * Link's own image viewer, on the PC, the phone and the TV: which of the listed images is open, the
 * picture it shows, and stepping to the previous or next one.
 *
 * It shows a screen-sized preview the device makes (about 100 KB instead of several MB) and the full
 * picture only on "Full quality". On the PC that is the original, streamed. The phone's page cannot read
 * the loopback stream (release builds allow no cleartext), so there the device re-encodes the photo at
 * up to 4096 px instead, which looks the same on any screen.
 */
export function useImageViewer<T extends ViewableImage>(deviceId: string, items: T[], itemsRef: RefObject<T[]>) {
  // Index into viewableImages of the image in the viewer; Previous/Next move it and an effect
  // resolves its URL.
  const [viewingIndex, setViewingIndex] = useState<number | null>(null);
  const [viewingUrl, setViewingUrl] = useState<string | null>(null);
  // True while the viewer shows a device-made preview rather than the full picture.
  const [viewingIsPreview, setViewingIsPreview] = useState(false);
  // The picture could not be shown here at all (the device cannot render it).
  const [viewingFailed, setViewingFailed] = useState(false);

  // Images Previous/Next step through, in the same order as the visible list.
  const viewableImages = useMemo(() => items.filter(isViewable), [items]);

  // The full picture: the original's stream on the PC, the device's largest rendering on the phone.
  const loadFull = useCallback(async (item: ViewableImage): Promise<string | null> => {
    if (linkApi.isMobile) return fetchPreview(deviceId, item, FULL_SIDE);
    return (await linkApi.fsGetStreamUrl(deviceId, item.path)) || null;
  }, [deviceId]);

  // What the viewer shows for the current image: a small device-made preview where one helps
  // (see wantsPreview), otherwise the full picture. `active` discards a response that arrives after
  // the user has moved on or closed the viewer.
  useEffect(() => {
    if (viewingIndex === null) return;
    const item = viewableImages[viewingIndex];
    if (!item) return;
    let active = true;

    const showFull = async () => {
      try {
        const url = await loadFull(item);
        if (!active) return;
        setViewingIsPreview(false);
        setViewingUrl(url);
        setViewingFailed(!url);
      } catch {
        if (active) setViewingFailed(true);
      }
    };

    setViewingUrl(null);
    setViewingFailed(false);
    (async () => {
      if (!wantsPreview(item)) {
        await showFull();
        return;
      }
      try {
        const url = await fetchPreview(deviceId, item);
        if (!active) return;
        setViewingIsPreview(true);
        setViewingUrl(url);
        // Warm the next photo once this one is on screen, so stepping forward feels instant. Not when
        // data is precious, and never more than one ahead.
        const next = viewableImages[(viewingIndex + 1) % viewableImages.length];
        if (next && next.path !== item.path && wantsPreview(next) && !dataIsPrecious()) {
          fetchPreview(deviceId, next).catch(() => {});
        }
      } catch {
        // The device could not make a preview (an unsupported file, or it is offline).
        if (active) await showFull();
      }
    })().catch(() => {
      if (active) setViewingUrl(null);
    });
    return () => { active = false; };
  }, [viewingIndex, viewableImages, deviceId, loadFull]);

  /** Opens the viewer on `item`. The viewer resolves its own image, so no stream URL is asked for here. */
  const openImage = useCallback((item: T) => {
    const viewables = (itemsRef.current ?? []).filter(isViewable);
    const idx = viewables.findIndex((i) => i.path === item.path);
    setViewingUrl(null);
    setViewingIndex(idx >= 0 ? idx : 0);
  }, [itemsRef]);

  const closeImage = useCallback(() => { setViewingIndex(null); setViewingUrl(null); setViewingFailed(false); }, []);

  const showFullQuality = useCallback(() => {
    if (viewingIndex === null) return;
    const item = viewableImages[viewingIndex];
    if (!item) return;
    loadFull(item).then((url) => {
      if (!url) return;
      setViewingIsPreview(false);
      setViewingUrl(url);
    }).catch(() => {});
  }, [viewingIndex, viewableImages, loadFull]);

  const showPrevImage = useCallback(() => {
    setViewingIndex((i) => (i === null || viewableImages.length === 0) ? i : (i - 1 + viewableImages.length) % viewableImages.length);
  }, [viewableImages.length]);

  const showNextImage = useCallback(() => {
    setViewingIndex((i) => (i === null || viewableImages.length === 0) ? i : (i + 1) % viewableImages.length);
  }, [viewableImages.length]);

  const viewingItem = viewingIndex !== null ? viewableImages[viewingIndex] : undefined;

  return {
    viewingItem,
    viewingUrl,
    viewingIsPreview,
    viewingFailed,
    hasMultiple: viewableImages.length > 1,
    openImage,
    closeImage,
    showFullQuality,
    showPrevImage,
    showNextImage,
  };
}

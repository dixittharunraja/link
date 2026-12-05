import { useCallback } from 'react';
import { toast } from '../../utils/toast';
import { t } from '../../i18n';
import {
  AUDIO_RE, BROWSER_AUDIO_RE, BROWSER_VIDEO_RE, DOCUMENT_RE, VIDEO_RE, VIEWER_IMAGE_RE, VLC_PLAY_STORE_URL, VLC_WEBSITE_URL,
  errorText, type FsEntry,
} from './fileTypes';
import { link as linkApi } from '../../bridge/link';
import '../../i18n/en/files';


// Suggests VLC, which plays nearly every format, and opens its install page if the user agrees:
// the Play Store on a phone, videolan.org on a PC.
function offerVlc(reason: string) {
  if (window.confirm(`${reason}\n\n${t('files.offerVlc')}`)) {
    linkApi.openExternal(linkApi.isMobile ? VLC_PLAY_STORE_URL : VLC_WEBSITE_URL).catch(() => {});
  }
}

interface OpenItemDeps {
  deviceId: string;
  loadDirectory: (path: string) => void;
  openDocument: (item: FsEntry) => Promise<void>;
  openImage: (item: FsEntry) => void;
}

/**
 * Opening an item: navigates into a folder, opens a document, or views/streams a media file. The
 * handler keeps a stable identity because FileRow and FileCell are memoized.
 */
export function useOpenItem({ deviceId, loadDirectory, openDocument, openImage }: OpenItemDeps) {
  return useCallback(async (item: FsEntry) => {
    if (item.isDirectory) {
      loadDirectory(item.path);
      return;
    }
    // Documents go through a read-only temp copy (see DOCUMENT_RE); everything else streams.
    if (DOCUMENT_RE.test(item.name)) {
      await openDocument(item);
      return;
    }

    try {
      // Images open in Link's own viewer on every platform; other media goes to the system player,
      // which handles codecs and seeking. The viewer resolves its own image (a small preview where it
      // can), so no stream URL is asked for here: fetching the original just to open the viewer would
      // defeat the preview.
      if (VIEWER_IMAGE_RE.test(item.name)) {
        openImage(item);
        return;
      }

      const url = await linkApi.fsGetStreamUrl(deviceId, item.path);
      if (!url) throw new Error(t('files.noStreaming'));

      const isVideo = VIDEO_RE.test(item.name);
      const isAudio = AUDIO_RE.test(item.name);
      let result;
      try {
        result = await linkApi.openExternal(url);
      } catch (err) {
        // On a phone the open fails outright when no installed app plays this type.
        if (isVideo || isAudio) {
          offerVlc(t('files.noPlayer', { name: item.name }));
          return;
        }
        throw err;
      }
      // A browser downloads formats it cannot play, which looks broken, so explain it.
      if (result?.method === 'browser'
        && ((isVideo && !BROWSER_VIDEO_RE.test(item.name)) || (isAudio && !BROWSER_AUDIO_RE.test(item.name)))) {
        offerVlc(t('files.browserCannotPlay', { ext: item.name.split('.').pop()?.toUpperCase() ?? '' }));
      }
    } catch (err) {
      toast.error(t('files.openFailed', { reason: errorText(err) }));
    }
  }, [loadDirectory, deviceId, openDocument, openImage]);
}

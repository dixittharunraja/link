import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { errorMessage } from '../../utils/errors';
import { t } from '../../i18n';
import type { FsEntryInfo } from '../../types/link';
import { READDIR_PAGE, type FsEntry, type FsRoot } from './fileTypes';
import { link as linkApi } from '../../bridge/link';
import '../../i18n/en/files';


/**
 * Navigation within one device: its storage roots, the open folder and its entries (loaded in pages),
 * and Back to the parent folder or the roots.
 */
export function useFileListing(deviceId: string, scrollRef: RefObject<HTMLDivElement | null>) {
  const [roots, setRoots] = useState<FsRoot[]>([]);
  const [currentPath, setCurrentPath] = useState<string | null>(null);
  const [items, setItems] = useState<FsEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // What the last navigation asked for (a folder path, or null for the roots), so Retry repeats it.
  const lastRequestRef = useRef<string | null>(null);
  // Bumped by every navigation, so the remaining pages of a folder that was left stop loading.
  const loadSeqRef = useRef(0);

  const loadRoots = useCallback(async () => {
    loadSeqRef.current++;
    lastRequestRef.current = null;
    setLoading(true);
    setError(null);
    try {
      // The phone's file server may still be starting right after launch, so retry once quietly.
      let res;
      try {
        res = await linkApi.fsListRoots(deviceId);
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        res = await linkApi.fsListRoots(deviceId);
      }
      setRoots(res || []);
      setCurrentPath(null);
      setItems([]);
    } catch (err) {
      // Tauri rejects with a plain string, so err.message is usually undefined.
      const reason = errorMessage(err, '');
      setError(reason ? t('files.rootsFailedReason', { reason }) : t('files.rootsFailed'));
    } finally {
      setLoading(false);
    }
  }, [deviceId]);

  // loadRoots and loadDirectory report their own failures in `error`, so callers need not wait on them.
  useEffect(() => {
    void loadRoots();
  }, [loadRoots]);

  // A folder arrives in pages: the first one is shown as soon as it lands (only its entries were
  // stat'ed on the device), and later pages are appended and re-sorted with the rest.
  const loadDirectory = useCallback(async (path: string) => {
    const seq = ++loadSeqRef.current;
    lastRequestRef.current = path;
    setLoading(true);
    setError(null);
    const sep = path.endsWith('/') || path.endsWith('\\') ? '' : '/';
    const withPaths = (entries: FsEntryInfo[]): FsEntry[] => entries.map((item) => ({ ...item, path: `${path}${sep}${item.name}` }));
    try {
      let page = await linkApi.fsReaddir(deviceId, path, 0, READDIR_PAGE);
      if (seq !== loadSeqRef.current) return;
      setItems(withPaths(page.entries));
      setCurrentPath(path);
      // A new directory starts at the top; DirectoryView re-reads the offset when `items` changes.
      if (scrollRef.current) scrollRef.current.scrollTop = 0;
      setLoading(false);
      let offset = page.entries.length;
      while (page.hasMore && page.entries.length > 0) {
        page = await linkApi.fsReaddir(deviceId, path, offset, READDIR_PAGE);
        if (seq !== loadSeqRef.current) return;
        offset += page.entries.length;
        const more = withPaths(page.entries);
        setItems((prev) => prev.concat(more));
      }
    } catch (err) {
      if (seq === loadSeqRef.current) setError(errorMessage(err, t('files.folderFailed', { path })));
    } finally {
      if (seq === loadSeqRef.current) setLoading(false);
    }
  }, [deviceId, scrollRef]);

  const handleBack = () => {
    if (!currentPath) return;

    // From a storage root, go back to the roots view.
    const isRoot = roots.some(r => r.path === currentPath);
    if (isRoot) {
      void loadRoots();
      return;
    }

    const parts = currentPath.split(/[\\/]/).filter(Boolean);
    if (parts.length <= 1) {
      void loadRoots();
    } else {
      // Keep the leading slash of an absolute Unix path.
      const isAbsoluteUnix = currentPath.startsWith('/');
      parts.pop();
      const parent = (isAbsoluteUnix ? '/' : '') + parts.join('/');
      void loadDirectory(parent);
    }
  };

  /** Reloads what is shown: the open folder, or the roots. */
  const reload = () => {
    if (currentPath) void loadDirectory(currentPath);
    else void loadRoots();
  };

  /** Repeats the navigation that failed (the folder that would not open, or the roots). */
  const retry = () => {
    const target = lastRequestRef.current;
    if (target !== null) void loadDirectory(target);
    else void loadRoots();
  };

  return { roots, currentPath, items, loading, setLoading, error, loadRoots, loadDirectory, handleBack, reload, retry };
}

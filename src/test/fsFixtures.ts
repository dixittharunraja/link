import type { FsEntryInfo } from '../types/link';
import { fakeLink } from './fakeLink';

/** A file or folder as the device lists it. */
export function entry(name: string, opts: Partial<FsEntryInfo> = {}): FsEntryInfo {
  return { name, size: 1000, isDirectory: false, mtime: 1_700_000_000_000, ...opts };
}

export const dir = (name: string, opts: Partial<FsEntryInfo> = {}) => entry(name, { isDirectory: true, size: 0, ...opts });

/**
 * Serves a fake device file system through fakeLink: `roots` for fsListRoots and a folder path → entries map
 * for fsReaddir (whole folder in one page). Returns the folders map so a test can change it before a reload.
 */
export function serveFs(
  folders: Record<string, FsEntryInfo[]>,
  roots: { name: string; path: string }[] = [{ name: 'Internal storage', path: '/sdcard' }],
): Record<string, FsEntryInfo[]> {
  fakeLink.mock('fsListRoots').mockResolvedValue(roots);
  fakeLink.mock('fsReaddir').mockImplementation(async (_deviceId: string, path: string) => {
    const entries = folders[path];
    if (!entries) throw new Error(`No such folder: ${path}`);
    return { entries, hasMore: false };
  });
  return folders;
}

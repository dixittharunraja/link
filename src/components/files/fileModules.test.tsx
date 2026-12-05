// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { useRef } from 'react';
import { useFileFilters } from './useFileFilters';
import { useSelection } from './useSelection';
import { acquireThumbSlot, buildThumbObjectUrl, evictOldestThumb, releaseThumbSlot, thumbCache } from './thumbCache';
import { dataIsPrecious, fetchPreview, previewKey, wantsPreview } from './previewCache';
import { DEVICE_DECODE_RE, DOCUMENT_RE, IMAGE_RE, VIDEO_RE, formatSize, type FsEntry } from './fileTypes';
import { fakeLink } from '../../test/fakeLink';

const item = (name: string, over: Partial<FsEntry> = {}): FsEntry => ({ name, path: `/d/${name}`, size: 100, isDirectory: false, ...over });

let urlCounter = 0;
beforeEach(() => {
  urlCounter = 0;
  URL.createObjectURL = vi.fn(() => `blob:u${++urlCounter}`);
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('fileTypes', () => {
  it('classifies files by extension', () => {
    expect(IMAGE_RE.test('a.JPG')).toBe(true);
    expect(IMAGE_RE.test('a.heic')).toBe(false);
    expect(DEVICE_DECODE_RE.test('a.HEIF')).toBe(true);
    expect(VIDEO_RE.test('movie.mkv')).toBe(true);
    expect(DOCUMENT_RE.test('report.docx')).toBe(true);
    expect(formatSize(1536)).toMatch(/^1\.5\s?kB$/i);
  });
});

describe('useFileFilters', () => {
  const items = [item('b.txt', { size: 5, mtime: 3 }), item('A', { isDirectory: true }), item('c.txt', { size: 1, mtime: 9 }), item('.git', { isDirectory: true })];

  it('hides dotfiles, puts folders first, and sorts by name, size and date both ways', () => {
    const { result } = renderHook(() => useFileFilters(items));
    expect(result.current.filteredItems.map((i) => i.name)).toEqual(['A', 'b.txt', 'c.txt']);
    act(() => result.current.toggleSort('size'));
    expect(result.current.filteredItems.map((i) => i.name)).toEqual(['A', 'c.txt', 'b.txt']);
    act(() => result.current.toggleSort('size'));
    expect(result.current.sortOrder).toBe('desc');
    expect(result.current.filteredItems.map((i) => i.name)).toEqual(['A', 'b.txt', 'c.txt']);
    act(() => result.current.toggleSort('date'));
    expect(result.current.sortOrder).toBe('asc');
    expect(result.current.filteredItems.map((i) => i.name)).toEqual(['A', 'b.txt', 'c.txt']);
  });

  it('filters by a case-insensitive search and remembers showing hidden files', async () => {
    const { result } = renderHook(() => useFileFilters(items));
    act(() => result.current.setSearchQuery('  C.T '));
    await waitFor(() => expect(result.current.filteredItems.map((i) => i.name)).toEqual(['c.txt']));
    act(() => result.current.setSearchQuery(''));
    act(() => result.current.toggleShowHidden());
    await waitFor(() => expect(result.current.filteredItems.map((i) => i.name)).toEqual(['.git', 'A', 'b.txt', 'c.txt']));
    expect(result.current.filteredItemsRef.current).toHaveLength(4);
    const second = renderHook(() => useFileFilters(items));
    expect(second.result.current.showHidden).toBe(true);
  });
});

describe('useSelection', () => {
  function setup(shown: FsEntry[]) {
    return renderHook(({ path }) => {
      const ref = useRef(shown);
      return useSelection('dev', path, ref);
    }, { initialProps: { path: '/d' as string | null } });
  }

  it('toggles items, selects all and none, and clears when the folder changes', () => {
    const shown = [item('a'), item('b')];
    const { result, rerender } = setup(shown);
    expect(result.current.selectMode).toBe(false);
    act(() => result.current.handleSelect(shown[0]));
    expect(result.current.selectMode).toBe(true);
    act(() => result.current.handleSelect(shown[0]));
    expect(result.current.selected.size).toBe(0);
    act(() => result.current.toggleSelectAll());
    expect([...result.current.selected]).toEqual(['/d/a', '/d/b']);
    act(() => result.current.toggleSelectAll());
    expect(result.current.selected.size).toBe(0);
    act(() => result.current.handleSelect(shown[1]));
    rerender({ path: '/other' });
    expect(result.current.selected.size).toBe(0);
  });

  it('select all on an empty folder selects nothing', () => {
    const { result } = setup([]);
    act(() => result.current.toggleSelectAll());
    expect(result.current.selectMode).toBe(false);
  });
});

describe('thumbCache', () => {
  it('evicts the oldest thumbnail and revokes its object URL', () => {
    thumbCache.clear();
    evictOldestThumb();
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
    thumbCache.set('k1', 'blob:1');
    thumbCache.set('k2', 'blob:2');
    evictOldestThumb();
    expect([...thumbCache.keys()]).toEqual(['k2']);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:1');
    thumbCache.clear();
  });

  it('grants four slots, queues the rest newest-first, and skips stale waiters', async () => {
    const granted = await Promise.all([0, 1, 2, 3].map(() => acquireThumbSlot(() => false)));
    expect(granted).toEqual([true, true, true, true]);
    const order: string[] = [];
    let staleB = false;
    const a = acquireThumbSlot(() => false).then((g) => order.push(`a:${g}`));
    const b = acquireThumbSlot(() => staleB).then((g) => order.push(`b:${g}`));
    const c = acquireThumbSlot(() => false).then((g) => order.push(`c:${g}`));
    releaseThumbSlot(); // newest (c) first
    await c;
    staleB = true;
    releaseThumbSlot(); // b is stale and dropped, a gets the slot
    await Promise.all([a, b]);
    expect(order).toEqual(['c:true', 'b:false', 'a:true']);
    // a and c took over released slots, so four are still held.
    for (let i = 0; i < 4; i++) releaseThumbSlot();
    expect(await acquireThumbSlot(() => false)).toBe(true);
    releaseThumbSlot();
  });

  it('scales a large image down on a canvas and falls back to the original blob', async () => {
    const close = vi.fn();
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 1280, height: 640, close })));
    const drawImage = vi.fn();
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, cb: BlobCallback) {
      cb(new Blob(['small']));
    });
    expect(await buildThumbObjectUrl(new Blob(['big']))).toBe('blob:u1');
    expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 320, 160);
    expect(close).toHaveBeenCalled();

    getContext.mockReturnValue(null);
    expect(await buildThumbObjectUrl(new Blob(['big']))).toBe('blob:u2');

    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 100, height: 50, close })));
    expect(await buildThumbObjectUrl(new Blob(['tiny']))).toBe('blob:u3');

    vi.stubGlobal('createImageBitmap', vi.fn(async () => { throw new Error('bad image'); }));
    expect(await buildThumbObjectUrl(new Blob(['?']))).toBe('blob:u4');
  });
});

describe('previewCache', () => {
  it('wants a preview only for large stills and HEIC', () => {
    expect(wantsPreview({ name: 'a.heic', size: 1 })).toBe(true);
    expect(wantsPreview({ name: 'a.jpg', size: 500 * 1024 })).toBe(true);
    expect(wantsPreview({ name: 'a.jpg', size: 1024 })).toBe(false);
    expect(wantsPreview({ name: 'a.gif', size: 5_000_000 })).toBe(false);
    expect(wantsPreview({ name: 'a.ico', size: 5_000_000 })).toBe(false);
  });

  it('keys on path, size and mtime', () => {
    expect(previewKey('d', { path: '/p', size: 2 })).toBe('d:/p:2:0');
    expect(previewKey('d', { path: '/p', size: 2, mtime: 7 })).toBe('d:/p:2:7');
  });

  it('asks the device once for concurrent requests, caches it, and keeps at most eight', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ blob: async () => new Blob(['p']) })));
    const first = { path: '/p0', size: 1 };
    const [a, b] = await Promise.all([fetchPreview('dev', first), fetchPreview('dev', first)]);
    expect(a).toBe(b);
    expect(fakeLink.mock('fsThumbnail')).toHaveBeenCalledTimes(1);
    expect(await fetchPreview('dev', first)).toBe(a);
    expect(fakeLink.mock('fsThumbnail')).toHaveBeenCalledTimes(1);

    for (let i = 1; i <= 8; i++) await fetchPreview('dev', { path: `/p${i}`, size: 1 });
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(a);
    // The evicted one is fetched again.
    await fetchPreview('dev', first);
    expect(fakeLink.mock('fsThumbnail')).toHaveBeenCalledTimes(10);
  });

  it('a failed request is not cached', async () => {
    fakeLink.mock('fsThumbnail').mockRejectedValueOnce(new Error('offline'));
    await expect(fetchPreview('dev', { path: '/fail', size: 1 })).rejects.toThrow('offline');
    vi.stubGlobal('fetch', vi.fn(async () => ({ blob: async () => new Blob(['p']) })));
    await expect(fetchPreview('dev', { path: '/fail', size: 1 })).resolves.toMatch(/^blob:/);
  });

  it('treats Data Saver and 2G as precious data', () => {
    const nav = navigator as Navigator & { connection?: unknown };
    expect(dataIsPrecious()).toBe(false);
    Object.defineProperty(nav, 'connection', { value: { saveData: true }, configurable: true });
    expect(dataIsPrecious()).toBe(true);
    Object.defineProperty(nav, 'connection', { value: { effectiveType: 'slow-2g' }, configurable: true });
    expect(dataIsPrecious()).toBe(true);
    Object.defineProperty(nav, 'connection', { value: { effectiveType: '4g' }, configurable: true });
    expect(dataIsPrecious()).toBe(false);
    Object.defineProperty(nav, 'connection', { value: undefined, configurable: true });
  });
});

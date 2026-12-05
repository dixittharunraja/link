// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createRef } from 'react';
import FileThumbnail from './FileThumbnail';
import { FileCell, FileRow } from './FileItems';
import DirectoryView from './DirectoryView';
import ItemActionSheet from './ItemActionSheet';
import TransferProgress from './TransferProgress';
import { THUMB_CACHE_LIMIT, thumbCache } from './thumbCache';
import { previewKey } from './previewCache';
import type { FsEntry } from './fileTypes';
import { fakeLink } from '../../test/fakeLink';

const item = (name: string, over: Partial<FsEntry> = {}): FsEntry => ({ name, path: `/d/${name}`, size: 100, isDirectory: false, mtime: 5, ...over });

/** An IntersectionObserver whose targets come into view as soon as they are observed. */
class VisibleObserver {
  constructor(private cb: IntersectionObserverCallback) {}
  observe(target: Element) {
    this.cb([{ isIntersecting: true, target } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
  }
  unobserve() {}
  disconnect() {}
  takeRecords() { return []; }
}

const OriginalObserver = window.IntersectionObserver;
let urls = 0;

beforeEach(() => {
  urls = 0;
  thumbCache.clear();
  window.IntersectionObserver = VisibleObserver as unknown as typeof IntersectionObserver;
  URL.createObjectURL = vi.fn(() => `blob:t${++urls}`);
  URL.revokeObjectURL = vi.fn();
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, blob: async () => new Blob(['img']) })));
});

afterEach(() => {
  window.IntersectionObserver = OriginalObserver;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('FileThumbnail', () => {
  it('shows a file icon for non-images and asks for nothing', () => {
    const { container } = render(<FileThumbnail deviceId="dev" item={item('a.txt')} />);
    expect(container.querySelector('svg')).toBeInTheDocument();
    expect(fakeLink.mock('fsThumbnail')).not.toHaveBeenCalled();
  });

  it('loads a device thumbnail once in view and caches it', async () => {
    const photo = item('p.jpg');
    const { container, unmount } = render(<FileThumbnail deviceId="dev" item={photo} />);
    await waitFor(() => expect(container.querySelector('img')).toHaveAttribute('src', 'blob:t1'));
    expect(fakeLink.mock('fsThumbnail')).toHaveBeenCalledWith('dev', '/d/p.jpg', 100, 5);
    expect(thumbCache.get(previewKey('dev', photo))).toBe('blob:t1');
    unmount();
    // A revisit paints from the cache without asking again.
    const again = render(<FileThumbnail deviceId="dev" item={photo} />);
    expect(again.container.querySelector('img')).toHaveAttribute('src', 'blob:t1');
    expect(fakeLink.mock('fsThumbnail')).toHaveBeenCalledTimes(1);
  });

  it('fetches formats the device does not convert over the stream and shrinks them here', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 64, height: 64, close: vi.fn() })));
    const { container } = render(<FileThumbnail deviceId="dev" item={item('i.ico')} />);
    await waitFor(() => expect(container.querySelector('img')).toBeInTheDocument());
    expect(fakeLink.mock('fsGetStreamUrl')).toHaveBeenCalledWith('dev', '/d/i.ico');
    expect(fetch).toHaveBeenCalledWith('http://127.0.0.1:9/stream');
  });

  it('stays blank when the stream fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 500 })));
    const { container } = render(<FileThumbnail deviceId="dev" item={item('i.avif')} />);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    await waitFor(() => expect(container.querySelector('svg')).not.toBeInTheDocument());
    expect(container.querySelector('img')).not.toBeInTheDocument();
  });

  it('stays blank without a stream URL', async () => {
    fakeLink.mock('fsGetStreamUrl').mockResolvedValue('');
    const { container } = render(<FileThumbnail deviceId="dev" item={item('i.avif')} />);
    await waitFor(() => expect(fakeLink.mock('fsGetStreamUrl')).toHaveBeenCalled());
    await waitFor(() => expect(container.querySelector('svg')).not.toBeInTheDocument());
    expect(container.querySelector('img')).not.toBeInTheDocument();
  });

  it('evicts the oldest cached thumbnail when the cache is full', async () => {
    for (let i = 0; i < THUMB_CACHE_LIMIT; i++) thumbCache.set(`old${i}`, `blob:old${i}`);
    const { container } = render(<FileThumbnail deviceId="dev" item={item('new.png')} />);
    await waitFor(() => expect(container.querySelector('img')).toBeInTheDocument());
    expect(thumbCache.has('old0')).toBe(false);
    expect(thumbCache.size).toBe(THUMB_CACHE_LIMIT);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:old0');
  });

  it('revokes a thumbnail that arrives after the cell left', async () => {
    let resolve: (v: string) => void = () => {};
    fakeLink.mock('fsThumbnail').mockReturnValue(new Promise<string>((r) => { resolve = r; }));
    const { unmount } = render(<FileThumbnail deviceId="dev" item={item('late.jpg')} />);
    await waitFor(() => expect(fakeLink.mock('fsThumbnail')).toHaveBeenCalled());
    unmount();
    await act(async () => { resolve('data:image/jpeg;base64,AA'); });
    expect(thumbCache.size).toBe(0);
  });
});

describe('FileRow and FileCell presses', () => {
  it('a long touch press selects instead of opening; moving cancels it', () => {
    vi.useFakeTimers();
    const onOpen = vi.fn();
    const onSelect = vi.fn();
    const vibrate = vi.fn();
    Object.defineProperty(navigator, 'vibrate', { value: vibrate, configurable: true });
    render(<FileRow item={item('a.txt')} downloading={false} onOpen={onOpen} onDownload={vi.fn()} onRename={vi.fn()} onDelete={vi.fn()} onSelect={onSelect} />);
    const row = screen.getByRole('button', { name: /^a\.txt/ });

    fireEvent.touchStart(row, { touches: [{ clientX: 0, clientY: 0 }] });
    act(() => { vi.advanceTimersByTime(500); });
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(vibrate).toHaveBeenCalledWith(15);
    fireEvent.touchEnd(row);
    // The click that ends a long press does not open the item.
    fireEvent.click(row);
    expect(onOpen).not.toHaveBeenCalled();

    fireEvent.touchStart(row, { touches: [{ clientX: 0, clientY: 0 }] });
    fireEvent.touchMove(row, { touches: [{ clientX: 40, clientY: 0 }] });
    act(() => { vi.advanceTimersByTime(600); });
    expect(onSelect).toHaveBeenCalledTimes(1);
    fireEvent.click(row);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('Space opens a focused cell, clicks on its own buttons do not, and select mode hides actions', async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    const onDownload = vi.fn();
    const onSelect = vi.fn();
    const props = { deviceId: 'dev', item: item('notes.txt'), downloading: false, onOpen, onDownload, onRename: vi.fn(), onDelete: vi.fn(), onSelect };
    const { rerender } = render(<FileCell {...props} />);
    screen.getByRole('button', { name: /^notes\.txt/ }).focus();
    await user.keyboard(' ');
    expect(onOpen).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Download notes.txt' }));
    expect(onDownload).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledTimes(1);

    rerender(<FileCell {...props} selectMode selected />);
    expect(screen.queryByRole('button', { name: 'Download notes.txt' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^notes\.txt/ })).toHaveAttribute('aria-pressed', 'true');
    await user.click(screen.getByRole('button', { name: /^notes\.txt/ }));
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it('a downloading row disables its download button', () => {
    render(<FileRow item={item('a.txt')} downloading onOpen={vi.fn()} onDownload={vi.fn()} onRename={vi.fn()} onDelete={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Download a.txt' })).toBeDisabled();
  });

  it('a row with a More button opens the action sheet callback', async () => {
    const onMore = vi.fn();
    render(<FileRow item={item('a.txt')} downloading={false} onOpen={vi.fn()} onDownload={vi.fn()} onRename={vi.fn()} onDelete={vi.fn()} onMore={onMore} />);
    await userEvent.click(screen.getByRole('button', { name: 'Actions for a.txt' }));
    expect(onMore).toHaveBeenCalledWith(expect.objectContaining({ name: 'a.txt' }));
  });
});

describe('ItemActionSheet', () => {
  it('runs an action and closes; Escape closes', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onRename = vi.fn();
    render(<ItemActionSheet item={item('a.txt', { size: 2048 })} downloading={false} onClose={onClose} onDownload={vi.fn()} onRename={onRename} onDelete={vi.fn()} />);
    const sheet = screen.getByRole('dialog', { name: 'a.txt' });
    expect(sheet).toHaveTextContent(/2(\.0)?\s?kB/i);
    await user.click(screen.getByRole('button', { name: 'Rename' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onRename).toHaveBeenCalledWith(expect.objectContaining({ name: 'a.txt' }));
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('names a folder download and disables it while downloading', () => {
    render(<ItemActionSheet item={item('Pics', { isDirectory: true })} downloading onClose={vi.fn()} onDownload={vi.fn()} onRename={vi.fn()} onDelete={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Download folder' })).toBeDisabled();
    expect(screen.getByRole('dialog')).toHaveTextContent('Folder');
  });
});

describe('DirectoryView windowing', () => {
  const many = Array.from({ length: 500 }, (_, i) => item(`f${String(i).padStart(3, '0')}.txt`));

  function renderWindowed(viewMode: 'list' | 'grid') {
    const scroller = document.createElement('div');
    Object.defineProperty(scroller, 'clientHeight', { value: 410, configurable: true });
    Object.defineProperty(scroller, 'clientWidth', { value: 600, configurable: true });
    document.body.appendChild(scroller);
    const scrollRef = createRef<HTMLDivElement | null>() as React.MutableRefObject<HTMLDivElement | null>;
    scrollRef.current = scroller;
    const noop = vi.fn();
    const utils = render(
      <DirectoryView scrollRef={scrollRef} viewMode={viewMode} items={many} deviceId="dev" downloadingPath={null}
        sortBy="name" sortOrder="asc" onToggleSort={noop} onOpen={noop} onDownload={noop} onRename={noop} onDelete={noop}
        selectMode={false} selected={new Set()} onSelect={noop} onToggleAll={noop} />,
      { container: scroller },
    );
    return { scroller, ...utils };
  }

  it('renders only the rows around the scroll position in list view', async () => {
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { cb(0); return 1; });
    const { scroller } = renderWindowed('list');
    const shown = () => screen.getAllByRole('button').filter((b) => b.hasAttribute('data-item-main') && b.closest('.fx-row'));
    expect(shown().length).toBeLessThan(40);
    expect(shown()[0]).toHaveAccessibleName(/^f000\.txt/);
    scroller.scrollTop = 41 * 200 + 38;
    fireEvent.scroll(scroller);
    await waitFor(() => expect(shown()[0]).toHaveAccessibleName(/^f194\.txt/));
    expect(screen.queryByRole('button', { name: /^f000\.txt/ })).not.toBeInTheDocument();
  });

  it('renders only the visible rows of tiles in icon view', async () => {
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { cb(0); return 1; });
    const { scroller } = renderWindowed('grid');
    const shown = () => screen.getAllByRole('button').filter((b) => b.hasAttribute('data-item-main') && b.closest('.fx-cell'));
    // 600px wide: 3 columns of 130px with 16px gaps.
    expect(shown().length).toBeLessThan(40);
    scroller.scrollTop = 161 * 50 + 20;
    fireEvent.scroll(scroller);
    await waitFor(() => expect(shown()[0]).toHaveAccessibleName(/^f144\.txt/));
  });
});

describe('TransferProgress', () => {
  it('shows an upload without a speed, and an unknown total as zero progress', () => {
    render(<TransferProgress progress={{ transferId: 't', direction: 'upload', name: 'u.bin', transferred: 5, total: 0 }} speed="" onCancel={vi.fn()} />);
    expect(screen.getByRole('progressbar', { name: 'Uploading u.bin' })).toHaveAttribute('aria-valuenow', '0');
    expect(screen.getByRole('status')).toHaveTextContent('Uploading u.bin');
  });
});

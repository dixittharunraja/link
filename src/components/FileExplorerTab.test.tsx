// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FilesTab } from './FileExplorerTab';
import type { PeerDevice } from '../types/peer';
import type { LinkApi } from '../types/link';
import { fakeLink } from '../test/fakeLink';
import { dir, entry, serveFs } from '../test/fsFixtures';
import { dismissToast, getToasts } from '../utils/toast';
import { handleHardwareBack } from '../utils/backNav';

const DEVICE = 'phone-1';

const peer = (over: Partial<PeerDevice> = {}): PeerDevice => ({
  deviceId: DEVICE, name: 'Phone', trusted: true, connected: true, ...over,
});

type ProgressInfo = Parameters<Parameters<NonNullable<LinkApi['onFsTransferProgress']>>[0]>[0];
// Typed by hand: the event's payload, as the native side sends it.
const emitProgress = (info: ProgressInfo) =>
  (fakeLink.emit as (name: 'onFsTransferProgress', payload: ProgressInfo) => void)('onFsTransferProgress', info);

const toastTexts = () => getToasts().map((t) => t.message);

function renderExplorer() {
  const user = userEvent.setup();
  render(<FilesTab peers={new Map([[DEVICE, peer()]])} selectedDeviceId={DEVICE} />);
  return user;
}

/** Opens the default root and waits for its listing. */
async function openRoot(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: 'Open Internal storage' }));
  await screen.findByRole('button', { name: 'Sort by Size' });
}

const rowNames = () =>
  screen.getAllByRole('button').filter((b) => b.hasAttribute('data-item-main') && b.closest('.fx-row')).map((b) => b.getAttribute('aria-label') ?? '');

beforeEach(() => {
  for (const t of getToasts()) dismissToast(t.id);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('FilesTab without a device', () => {
  it('asks to choose a device when one is eligible', () => {
    render(<FilesTab peers={new Map([[DEVICE, peer()]])} selectedDeviceId={null} />);
    expect(screen.getByText('Choose a device')).toBeInTheDocument();
  });

  it('explains how to share files when no device allows it', () => {
    render(<FilesTab peers={new Map([[DEVICE, peer({ allowedCapabilities: ['ping'] })]])} selectedDeviceId={null} />);
    expect(screen.getByText('No device shares its files yet')).toBeInTheDocument();
  });
});

describe('FileExplorerTab listing and navigation', () => {
  it('lists the storage roots, then a folder sorted folders-first by name', async () => {
    serveFs({ '/sdcard': [entry('b.txt'), dir('Music'), entry('a10.txt'), entry('a2.txt'), entry('.hidden')] });
    const user = renderExplorer();
    expect(await screen.findByText('Storage roots', { selector: 'div' })).toBeInTheDocument();
    await openRoot(user);
    expect(rowNames()).toEqual(['Folder Music', expect.stringMatching(/^a2\.txt/), expect.stringMatching(/^a10\.txt/), expect.stringMatching(/^b\.txt/)]);
    expect(screen.getByTitle('/sdcard')).toHaveTextContent('Location: /sdcard');
    expect(fakeLink.mock('fsReaddir')).toHaveBeenCalledWith(DEVICE, '/sdcard', 0, 500);
  });

  it('goes into a folder and Back returns to its parent, then to the roots', async () => {
    serveFs({ '/sdcard': [dir('DCIM')], '/sdcard/DCIM': [entry('x.txt')] });
    const user = renderExplorer();
    const back = await screen.findByRole('button', { name: 'Back' });
    expect(back).toBeDisabled();
    await openRoot(user);
    await user.click(screen.getByRole('button', { name: 'Folder DCIM' }));
    expect(await screen.findByTitle('/sdcard/DCIM')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(await screen.findByTitle('/sdcard')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(await screen.findByRole('button', { name: 'Open Internal storage' })).toBeInTheDocument();
  });

  it('Back from a nested folder outside the roots keeps an absolute path', async () => {
    serveFs({ '/home': [dir('me')], '/home/me': [dir('docs')], '/home/me/docs': [] }, [{ name: 'Home', path: '/home/me' }]);
    const user = renderExplorer();
    await user.click(await screen.findByRole('button', { name: 'Open Home' }));
    await user.click(await screen.findByRole('button', { name: 'Folder docs' }));
    expect(await screen.findByRole('status')).toHaveTextContent('This folder is empty');
    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(await screen.findByTitle('/home/me')).toBeInTheDocument();
  });

  it('streams a folder in pages and stops when the folder is left', async () => {
    const first = Array.from({ length: 3 }, (_, i) => entry(`p1-${i}.txt`));
    const second = [entry('p2-0.txt')];
    fakeLink.mock('fsListRoots').mockResolvedValue([{ name: 'Internal storage', path: '/sdcard' }]);
    fakeLink.mock('fsReaddir').mockImplementation(async (_d: string, _p: string, offset?: number) =>
      offset === 0 ? { entries: first, hasMore: true } : { entries: second, hasMore: false });
    const user = renderExplorer();
    await openRoot(user);
    expect(await screen.findByRole('button', { name: /^p2-0\.txt/ })).toBeInTheDocument();
    expect(fakeLink.mock('fsReaddir')).toHaveBeenLastCalledWith(DEVICE, '/sdcard', 3, 500);
  });

  it('shows the error with Try again when a folder fails, and retries that folder', async () => {
    const folders = serveFs({ '/sdcard': [dir('Locked')] });
    const user = renderExplorer();
    await openRoot(user);
    await user.click(screen.getByRole('button', { name: 'Folder Locked' }));
    expect(await screen.findByText('Could not open this location')).toBeInTheDocument();
    expect(screen.getByText('No such folder: /sdcard/Locked')).toBeInTheDocument();
    folders['/sdcard/Locked'] = [entry('ok.txt')];
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: /^ok\.txt/ })).toBeInTheDocument();
  });

  it('retries the roots once quietly, then reports the reason', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fakeLink.mock('fsListRoots').mockRejectedValue('server down');
    render(<FilesTab peers={new Map()} selectedDeviceId={DEVICE} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(1600); });
    expect(await screen.findByText('Could not load the device’s storage: server down')).toBeInTheDocument();
    expect(fakeLink.mock('fsListRoots')).toHaveBeenCalledTimes(2);
  });

  it('says when the device shares no storage, and Try again reloads the roots', async () => {
    fakeLink.mock('fsListRoots').mockResolvedValue([]);
    const user = renderExplorer();
    expect(await screen.findByText('No storage found')).toBeInTheDocument();
    serveFs({});
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: 'Open Internal storage' })).toBeInTheDocument();
  });
});

describe('FileExplorerTab filters, sort and view', () => {
  it('searches, shows hidden files, and tells an empty search apart from an empty folder', async () => {
    serveFs({ '/sdcard': [entry('notes.md'), entry('photo.jpg'), entry('.config')] });
    const user = renderExplorer();
    await openRoot(user);
    await user.type(screen.getByRole('searchbox', { name: 'Search files' }), 'NOTE');
    await waitFor(() => expect(rowNames()).toHaveLength(1));
    await user.clear(screen.getByRole('searchbox', { name: 'Search files' }));
    await user.type(screen.getByRole('searchbox', { name: 'Search files' }), 'zzz');
    expect(await screen.findByRole('status')).toHaveTextContent('Nothing matches your search');
    await user.clear(screen.getByRole('searchbox', { name: 'Search files' }));

    const hidden = screen.getByRole('button', { name: 'Show hidden files' });
    expect(hidden).toHaveAttribute('aria-pressed', 'false');
    await user.click(hidden);
    expect(hidden).toHaveAttribute('aria-pressed', 'true');
    expect(localStorage.getItem('link-fs-show-hidden')).toBe('true');
    await waitFor(() => expect(rowNames()).toHaveLength(3));
  });

  it('sorts by size and flips the order on a second click', async () => {
    serveFs({ '/sdcard': [entry('big', { size: 9000 }), entry('small', { size: 10 }), entry('mid', { size: 500 })] });
    const user = renderExplorer();
    await openRoot(user);
    await user.click(screen.getByRole('button', { name: 'Sort by Size' }));
    expect(rowNames().map((n) => n.split(',')[0])).toEqual(['small', 'mid', 'big']);
    await user.click(screen.getByRole('button', { name: /^Size, sorted ascending/ }));
    expect(rowNames().map((n) => n.split(',')[0])).toEqual(['big', 'mid', 'small']);
    expect(screen.getByRole('button', { name: /^Size, sorted descending/ })).toBeInTheDocument();
  });

  it('switches to icon view and back', async () => {
    serveFs({ '/sdcard': [dir('Folder A'), entry('readme.txt')] });
    const user = renderExplorer();
    await openRoot(user);
    await user.click(screen.getByRole('button', { name: 'Icon view' }));
    expect(screen.getByRole('button', { name: 'Icon view' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('button', { name: 'Sort by Size' })).not.toBeInTheDocument();
    expect(screen.getByText('Folder')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'List view' }));
    expect(screen.getByRole('button', { name: 'Sort by Size' })).toBeInTheDocument();
  });

  it('shows the roots as tiles in icon view', async () => {
    serveFs({});
    const user = renderExplorer();
    await screen.findByRole('button', { name: 'Open Internal storage' });
    await user.click(screen.getByRole('button', { name: 'Icon view' }));
    expect(screen.getByRole('button', { name: 'Open Internal storage' })).toHaveClass('fx-root');
  });
});

describe('FileExplorerTab selection', () => {
  it('Ctrl-click starts selection; clicks toggle; Select all; Escape leaves', async () => {
    serveFs({ '/sdcard': [entry('a.txt'), entry('b.txt'), entry('c.txt')] });
    const user = renderExplorer();
    await openRoot(user);
    await user.keyboard('{Control>}');
    await user.click(screen.getByRole('button', { name: /^a\.txt/ }));
    await user.keyboard('{/Control}');
    expect(screen.getByRole('status')).toHaveTextContent('1 selected');
    await user.click(screen.getByRole('button', { name: /^b\.txt/ }));
    expect(screen.getByRole('status')).toHaveTextContent('2 selected');
    expect(screen.getByRole('button', { name: /^b\.txt/ })).toHaveAttribute('aria-pressed', 'true');

    await user.click(screen.getByRole('checkbox', { name: 'Select all' }));
    expect(screen.getByRole('status')).toHaveTextContent('3 selected');
    await user.click(screen.getByRole('checkbox', { name: 'Select all' }));
    expect(screen.queryByRole('button', { name: 'Cancel selection' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('checkbox', { name: 'Select c.txt' }));
    expect(screen.getByRole('status')).toHaveTextContent('1 selected');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('button', { name: 'Cancel selection' })).not.toBeInTheDocument();
  });

  it('the hardware back button leaves selection mode first', async () => {
    serveFs({ '/sdcard': [entry('a.txt')] });
    const user = renderExplorer();
    await openRoot(user);
    await user.click(screen.getByRole('checkbox', { name: 'Select a.txt' }));
    expect(screen.getByRole('button', { name: 'Cancel selection' })).toBeInTheDocument();
    act(() => { expect(handleHardwareBack()).toBe(true); });
    expect(screen.queryByRole('button', { name: 'Cancel selection' })).not.toBeInTheDocument();
  });

  it('downloads the selection into one folder and reports partial failures', async () => {
    serveFs({ '/sdcard': [entry('a.txt'), entry('b.txt')] });
    fakeLink.mock('fsPickSaveDirectory').mockResolvedValue('C:/Downloads');
    fakeLink.mock('fsDownloadFile').mockImplementation(async (_d: string, path: string) => {
      if (path.endsWith('b.txt')) throw new Error('disk full');
      return true;
    });
    const user = renderExplorer();
    await openRoot(user);
    await user.click(screen.getByRole('checkbox', { name: 'Select all' }));
    await user.click(screen.getByRole('button', { name: 'Download selected' }));
    await waitFor(() => expect(toastTexts()).toContain('Downloaded 1 of 2. b.txt: disk full'));
    expect(fakeLink.mock('fsDownloadFile')).toHaveBeenCalledWith(DEVICE, '/sdcard/a.txt', 'C:/Downloads/a.txt');
    expect(screen.queryByRole('button', { name: 'Cancel selection' })).not.toBeInTheDocument();
  });

  it('downloading the selection does nothing when no folder is picked', async () => {
    serveFs({ '/sdcard': [entry('a.txt')] });
    const user = renderExplorer();
    await openRoot(user);
    await user.click(screen.getByRole('checkbox', { name: 'Select a.txt' }));
    await user.click(screen.getByRole('button', { name: 'Download selected' }));
    expect(fakeLink.mock('fsDownloadFile')).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Cancel selection' })).toBeInTheDocument();
  });

  it('deletes the selection after typing the confirm word', async () => {
    serveFs({ '/sdcard': [entry('a.txt'), dir('old')] });
    fakeLink.mock('fsDelete').mockImplementation(async (_d: string, path: string) => {
      if (path.endsWith('old')) throw 'busy';
      return true;
    });
    const user = renderExplorer();
    await openRoot(user);
    await user.click(screen.getByRole('checkbox', { name: 'Select all' }));
    await user.click(screen.getByRole('button', { name: 'Delete selected' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('Delete 2 items permanently?')).toBeInTheDocument();
    const confirm = within(dialog).getByRole('button', { name: 'Delete' });
    expect(confirm).toBeDisabled();
    await user.type(within(dialog).getByRole('textbox'), 'delete');
    await user.click(confirm);
    await waitFor(() => expect(toastTexts()).toContain('Could not delete 1 of 2. old: busy'));
    expect(fakeLink.mock('fsDelete')).toHaveBeenCalledTimes(2);
  });
});

describe('FileExplorerTab item actions and dialogs', () => {
  it('creates a folder and reloads the listing; an empty name does nothing', async () => {
    serveFs({ '/sdcard': [] });
    const user = renderExplorer();
    await openRoot(user);
    await user.click(screen.getByRole('button', { name: /New folder/ }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Create' }));
    expect(fakeLink.mock('fsCreateDirectory')).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: /New folder/ }));
    await user.type(screen.getByRole('textbox', { name: 'New folder' }), '  Trips {Enter}');
    await waitFor(() => expect(fakeLink.mock('fsCreateDirectory')).toHaveBeenCalledWith(DEVICE, '/sdcard/Trips'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('toasts when creating a folder fails', async () => {
    serveFs({ '/sdcard/': [] }, [{ name: 'Root', path: '/sdcard/' }]);
    fakeLink.mock('fsCreateDirectory').mockRejectedValue(new Error('read-only'));
    const user = renderExplorer();
    await user.click(await screen.findByRole('button', { name: 'Open Root' }));
    await user.click(await screen.findByRole('button', { name: /New folder/ }));
    await user.type(screen.getByRole('textbox', { name: 'New folder' }), 'X{Enter}');
    await waitFor(() => expect(toastTexts()).toContain('Could not create the folder: read-only'));
    expect(fakeLink.mock('fsCreateDirectory')).toHaveBeenCalledWith(DEVICE, '/sdcard/X');
  });

  it('renames an item in its folder; an unchanged name is not sent', async () => {
    serveFs({ '/sdcard': [entry('old.txt')] });
    const user = renderExplorer();
    await openRoot(user);
    await user.click(screen.getByRole('button', { name: 'Rename old.txt' }));
    expect(screen.getByText('New name for “old.txt”:')).toBeInTheDocument();
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Rename' }));
    expect(fakeLink.mock('fsRename')).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Rename old.txt' }));
    const input = screen.getByRole('textbox', { name: 'Rename item' });
    await user.clear(input);
    await user.type(input, 'new.txt{Enter}');
    await waitFor(() => expect(fakeLink.mock('fsRename')).toHaveBeenCalledWith(DEVICE, '/sdcard/old.txt', '/sdcard/new.txt'));
  });

  it('toasts a failed rename and a failed delete', async () => {
    serveFs({ '/sdcard': [entry('f.txt')] });
    fakeLink.mock('fsRename').mockRejectedValue('locked');
    fakeLink.mock('fsDelete').mockRejectedValue('denied');
    const user = renderExplorer();
    await openRoot(user);
    await user.click(screen.getByRole('button', { name: 'Rename f.txt' }));
    await user.type(screen.getByRole('textbox', { name: 'Rename item' }), '2{Enter}');
    await waitFor(() => expect(toastTexts()).toContain('Could not rename: locked'));

    await user.click(screen.getByRole('button', { name: 'Delete f.txt' }));
    await user.type(within(screen.getByRole('dialog')).getByRole('textbox'), 'DELETE{Enter}');
    await waitFor(() => expect(toastTexts()).toContain('Could not delete: denied'));
  });

  it('deletes one item and cancel closes the dialog without deleting', async () => {
    serveFs({ '/sdcard': [dir('Old')] });
    const user = renderExplorer();
    await openRoot(user);
    await user.click(screen.getByRole('button', { name: 'Delete Old' }));
    expect(screen.getByText(/Folders are deleted with everything inside them/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Delete Old' }));
    await user.type(within(screen.getByRole('dialog')).getByRole('textbox'), 'delete');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(fakeLink.mock('fsDelete')).toHaveBeenCalledWith(DEVICE, '/sdcard/Old'));
  });

  it('downloads a file to the picked path and a folder into the picked directory', async () => {
    serveFs({ '/sdcard': [entry('a.txt'), dir('Pics')] });
    fakeLink.mock('fsPickSavePath').mockResolvedValue('C:/a.txt');
    fakeLink.mock('fsPickSaveDirectory').mockResolvedValue('C:/out');
    const user = renderExplorer();
    await openRoot(user);
    await user.click(screen.getByRole('button', { name: 'Download a.txt' }));
    await waitFor(() => expect(toastTexts()).toContain('Downloaded a.txt'));
    expect(fakeLink.mock('fsDownloadFile')).toHaveBeenCalledWith(DEVICE, '/sdcard/a.txt', 'C:/a.txt');
    await user.click(screen.getByRole('button', { name: 'Download Pics' }));
    await waitFor(() => expect(fakeLink.mock('fsDownloadFile')).toHaveBeenCalledWith(DEVICE, '/sdcard/Pics', 'C:/out/Pics'));
  });

  it('a cancelled save picker downloads nothing; a failed download toasts', async () => {
    serveFs({ '/sdcard': [entry('a.txt')] });
    const user = renderExplorer();
    await openRoot(user);
    await user.click(screen.getByRole('button', { name: 'Download a.txt' }));
    expect(fakeLink.mock('fsDownloadFile')).not.toHaveBeenCalled();
    fakeLink.mock('fsPickSavePath').mockResolvedValue('C:/a.txt');
    fakeLink.mock('fsDownloadFile').mockRejectedValue(new Error('gone'));
    await user.click(screen.getByRole('button', { name: 'Download a.txt' }));
    await waitFor(() => expect(toastTexts()).toContain('Download failed: gone'));
  });
});

describe('FileExplorerTab transfers', () => {
  it('shows progress for this device only, with speed, and Cancel stops the transfer', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, now: 1_000_000 });
    serveFs({ '/sdcard': [entry('movie.bin', { size: 1000 })] });
    fakeLink.mock('fsPickSavePath').mockResolvedValue('C:/movie.bin');
    fakeLink.mock('fsDownloadFile').mockReturnValue(new Promise(() => {}));
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<FilesTab peers={new Map()} selectedDeviceId={DEVICE} />);
    await openRoot(user);
    await user.click(screen.getByRole('button', { name: 'Download movie.bin' }));
    await waitFor(() => expect(fakeLink.mock('fsDownloadFile')).toHaveBeenCalled());

    act(() => emitProgress({ transferId: 't9', direction: 'download', deviceId: 'other', path: '/x', transferred: 1, total: 2 }));
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();

    act(() => emitProgress({ transferId: 't1', direction: 'download', deviceId: DEVICE, path: '/sdcard/movie.bin', transferred: 0, total: 1000 }));
    vi.setSystemTime(1_002_000);
    act(() => emitProgress({ transferId: 't1', direction: 'download', deviceId: DEVICE, path: '/sdcard/movie.bin', transferred: 500, total: 1000 }));
    const bar = screen.getByRole('progressbar', { name: 'Downloading movie.bin' });
    expect(bar).toHaveAttribute('aria-valuenow', '50');
    expect(screen.getByText(/ of .* · /)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Cancel transfer of movie.bin' }));
    expect(fakeLink.mock('fsCancelTransfer')).toHaveBeenCalledWith('t1');
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
  });

  it('toasts when Cancel does not reach the transfer', async () => {
    serveFs({ '/sdcard': [entry('movie.bin', { size: 1000 })] });
    fakeLink.mock('fsPickSavePath').mockResolvedValue('C:/movie.bin');
    fakeLink.mock('fsDownloadFile').mockReturnValue(new Promise(() => {}));
    fakeLink.mock('fsCancelTransfer').mockRejectedValueOnce('no such transfer');
    const user = renderExplorer();
    await openRoot(user);
    await user.click(screen.getByRole('button', { name: 'Download movie.bin' }));
    act(() => emitProgress({ transferId: 't1', direction: 'download', deviceId: DEVICE, path: '/sdcard/movie.bin', transferred: 0, total: 1000 }));
    await user.click(screen.getByRole('button', { name: 'Cancel transfer of movie.bin' }));
    await waitFor(() => expect(toastTexts()).toContain('Could not cancel the transfer: no such transfer'));
  });

  it('uploads picked files into the open folder and reloads it', async () => {
    serveFs({ '/sdcard': [] });
    fakeLink.mock('fsPickUploadItems').mockResolvedValue(['C:/a.txt', 'C:/b.txt']);
    const user = renderExplorer();
    await openRoot(user);
    const upload = screen.getByRole('button', { name: /Upload/ });
    await user.click(upload);
    expect(upload).toHaveAttribute('aria-expanded', 'true');
    await user.click(screen.getByRole('menuitem', { name: 'Folders' }));
    await waitFor(() => expect(fakeLink.mock('fsUploadItem')).toHaveBeenCalledTimes(2));
    expect(fakeLink.mock('fsPickUploadItems')).toHaveBeenCalledWith('directory');
    expect(fakeLink.mock('fsUploadItem')).toHaveBeenCalledWith(DEVICE, 'C:/b.txt', '/sdcard');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('Escape closes the upload menu; a failed upload toasts', async () => {
    serveFs({ '/sdcard': [] });
    fakeLink.mock('fsPickUploadItems').mockResolvedValue(['C:/a.txt']);
    fakeLink.mock('fsUploadItem').mockRejectedValue('no space');
    const user = renderExplorer();
    await openRoot(user);
    await user.click(screen.getByRole('button', { name: /Upload/ }));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Upload/ }));
    await user.click(screen.getByRole('menuitem', { name: 'Files' }));
    await waitFor(() => expect(toastTexts()).toContain('Upload failed: no space'));
  });

  it('a failing upload picker toasts', async () => {
    serveFs({ '/sdcard': [] });
    fakeLink.mock('fsPickUploadItems').mockRejectedValue('picker crashed');
    const user = renderExplorer();
    await openRoot(user);
    await user.click(screen.getByRole('button', { name: /Upload/ }));
    await user.click(screen.getByRole('menuitem', { name: 'Files' }));
    await waitFor(() => expect(toastTexts()).toContain('Upload failed: picker crashed'));
  });

  it('uploads files dropped onto the listing', async () => {
    serveFs({ '/sdcard': [] });
    const user = renderExplorer();
    await openRoot(user);
    const zone = screen.getByRole('status').parentElement!.parentElement!;
    const file = new File(['x'], 'drop.txt');
    const { fireEvent } = await import('@testing-library/react');
    fireEvent.dragOver(zone);
    fireEvent.drop(zone, { dataTransfer: { files: [file] } });
    await waitFor(() => expect(fakeLink.mock('fsUploadItem')).toHaveBeenCalledWith(DEVICE, 'C:\\dropped\\drop.txt', '/sdcard'));
  });
});

describe('FileExplorerTab opening items', () => {
  it('opens documents through a temp copy and toasts a failure', async () => {
    serveFs({ '/sdcard': [entry('report.pdf')] });
    fakeLink.mock('fsOpenDocument').mockRejectedValueOnce('no viewer');
    const user = renderExplorer();
    await openRoot(user);
    await user.click(screen.getByRole('button', { name: /^report\.pdf/ }));
    await waitFor(() => expect(toastTexts()).toContain('Could not open: no viewer'));
    await user.click(screen.getByRole('button', { name: /^report\.pdf/ }));
    expect(fakeLink.mock('fsOpenDocument')).toHaveBeenLastCalledWith(DEVICE, '/sdcard/report.pdf');
  });

  it('streams video to the system player and offers VLC when the browser cannot play it', async () => {
    serveFs({ '/sdcard': [entry('clip.mkv'), entry('ok.mp4')] });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const user = renderExplorer();
    await openRoot(user);
    await user.click(screen.getByRole('button', { name: /^clip\.mkv/ }));
    await waitFor(() => expect(confirm).toHaveBeenCalled());
    expect(confirm.mock.calls[0][0]).toContain('cannot play MKV files');
    expect(fakeLink.mock('openExternal')).toHaveBeenLastCalledWith('https://www.videolan.org/vlc/');

    confirm.mockClear();
    await user.click(screen.getByRole('button', { name: /^ok\.mp4/ }));
    await waitFor(() => expect(fakeLink.mock('openExternal')).toHaveBeenLastCalledWith('http://127.0.0.1:9/stream'));
    expect(confirm).not.toHaveBeenCalled();
  });

  it('offers the Play Store when no app on a phone plays the audio', async () => {
    serveFs({ '/sdcard': [entry('song.mp3')] });
    fakeLink.setMobile(true);
    fakeLink.mock('openExternal').mockRejectedValueOnce('no activity');
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const user = renderExplorer();
    await openRoot(user);
    await user.click(screen.getByRole('button', { name: /^song\.mp3/ }));
    await waitFor(() => expect(confirm.mock.calls[0][0]).toContain('No app on this device can play song.mp3.'));
    expect(fakeLink.mock('openExternal')).toHaveBeenLastCalledWith('https://play.google.com/store/apps/details?id=org.videolan.vlc');
  });

  it('toasts when streaming is unavailable or opening another file fails', async () => {
    serveFs({ '/sdcard': [entry('data.bin'), entry('x.zip')] });
    fakeLink.mock('fsGetStreamUrl').mockResolvedValueOnce('');
    const user = renderExplorer();
    await openRoot(user);
    await user.click(screen.getByRole('button', { name: /^data\.bin/ }));
    await waitFor(() => expect(toastTexts()).toContain('Could not open: Streaming is not available for this device'));
    fakeLink.mock('openExternal').mockRejectedValueOnce('blocked');
    await user.click(screen.getByRole('button', { name: /^x\.zip/ }));
    await waitFor(() => expect(toastTexts()).toContain('Could not open: blocked'));
  });

  it('opens a row with Enter from the keyboard', async () => {
    serveFs({ '/sdcard': [dir('Kb')], '/sdcard/Kb': [] });
    const user = renderExplorer();
    await openRoot(user);
    screen.getByRole('button', { name: 'Folder Kb' }).focus();
    await user.keyboard('{Enter}');
    expect(await screen.findByTitle('/sdcard/Kb')).toBeInTheDocument();
  });
});

describe('FileExplorerTab image viewer', () => {
  it('opens a small image as its original, steps with buttons and arrows, and closes', async () => {
    serveFs({ '/sdcard': [entry('1.jpg'), entry('notes.txt'), entry('2.png'), entry('3.gif')] });
    fakeLink.mock('fsGetStreamUrl').mockImplementation(async (_d: string, path: string) => `http://dev/${path.split('/').pop()}`);
    const user = renderExplorer();
    await openRoot(user);
    await user.click(screen.getByRole('button', { name: /^2\.png/ }));
    const dialog = await screen.findByRole('dialog', { name: '2.png' });
    expect(await within(dialog).findByRole('img', { name: '2.png' })).toHaveAttribute('src', 'http://dev/2.png');
    expect(within(dialog).queryByRole('button', { name: 'Full quality' })).not.toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Next image' }));
    expect(await screen.findByRole('dialog', { name: '3.gif' })).toBeInTheDocument();
    await user.keyboard('{ArrowRight}');
    expect(await screen.findByRole('dialog', { name: '1.jpg' })).toBeInTheDocument();
    await user.keyboard('{ArrowLeft}');
    expect(await screen.findByRole('dialog', { name: '3.gif' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Previous image' }));
    expect(await screen.findByRole('dialog', { name: '2.png' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('shows a device preview of a large photo, and Full quality loads the original', async () => {
    serveFs({ '/sdcard': [entry('big.jpg', { size: 5_000_000 }), entry('next.jpg', { size: 5_000_000 })] });
    const created: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, blob: async () => new Blob(['x']) })));
    URL.createObjectURL = vi.fn(() => { const u = `blob:preview-${created.length}`; created.push(u); return u; });
    URL.revokeObjectURL = vi.fn();
    fakeLink.mock('fsGetStreamUrl').mockResolvedValue('http://dev/original.jpg');
    const user = renderExplorer();
    await openRoot(user);
    await user.click(screen.getByRole('button', { name: /^big\.jpg/ }));
    const dialog = await screen.findByRole('dialog', { name: 'big.jpg' });
    expect(await within(dialog).findByRole('img', { name: 'big.jpg' })).toHaveAttribute('src', 'blob:preview-0');
    expect(fakeLink.mock('fsThumbnail')).toHaveBeenCalledWith(DEVICE, '/sdcard/big.jpg', 5_000_000, 1_700_000_000_000, 1280);
    // The next photo is warmed once this one shows.
    await waitFor(() => expect(fakeLink.mock('fsThumbnail')).toHaveBeenCalledWith(DEVICE, '/sdcard/next.jpg', 5_000_000, 1_700_000_000_000, 1280));

    await user.click(within(dialog).getByRole('button', { name: 'Full quality' }));
    await waitFor(() => expect(within(dialog).getByRole('img', { name: 'big.jpg' })).toHaveAttribute('src', 'http://dev/original.jpg'));
    expect(within(dialog).queryByRole('button', { name: 'Full quality' })).not.toBeInTheDocument();
    vi.unstubAllGlobals();
  });

  it('falls back to the original when the device cannot make a preview', async () => {
    serveFs({ '/sdcard': [entry('photo.heic', { size: 10 })] });
    fakeLink.mock('fsThumbnail').mockRejectedValue('unsupported');
    fakeLink.mock('fsGetStreamUrl').mockResolvedValue('http://dev/photo.heic');
    const user = renderExplorer();
    await openRoot(user);
    await user.click(screen.getByRole('button', { name: /^photo\.heic/ }));
    const dialog = await screen.findByRole('dialog', { name: 'photo.heic' });
    expect(await within(dialog).findByRole('img', { name: 'photo.heic' })).toHaveAttribute('src', 'http://dev/photo.heic');
    expect(within(dialog).queryByRole('button', { name: 'Next image' })).not.toBeInTheDocument();
  });
});

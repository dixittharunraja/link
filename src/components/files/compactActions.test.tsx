// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { createEvent, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FilesTab } from '../FileExplorerTab';
import { fakeLink } from '../../test/fakeLink';
import { entry, serveFs } from '../../test/fsFixtures';

// On a phone each row has one "more" button that opens a bottom sheet (COMPACT_ACTIONS follows IS_ANDROID).
vi.mock('../../utils/platform', () => ({ IS_ANDROID: true, IS_TV: false, GUEST_REMOTE_CONTROL_ID: 'guest-remote-control' }));

describe('Files on a phone', () => {
  it('row actions live in a bottom sheet, and the selection bar shows icons only', async () => {
    serveFs({ '/sdcard': [entry('a.txt'), entry('b.txt')] });
    fakeLink.mock('fsPickSavePath').mockResolvedValue('/storage/a.txt');
    const user = userEvent.setup();
    render(<FilesTab peers={new Map()} selectedDeviceId="phone" />);
    await user.click(await screen.findByRole('button', { name: 'Open Internal storage' }));
    expect(await screen.findByRole('button', { name: 'Actions for a.txt' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Download a.txt' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Actions for a.txt' }));
    const sheet = screen.getByRole('dialog', { name: 'a.txt' });
    await user.click(screen.getByRole('button', { name: 'Download' }));
    expect(sheet).not.toBeInTheDocument();
    await waitFor(() => expect(fakeLink.mock('fsDownloadFile')).toHaveBeenCalledWith('phone', '/sdcard/a.txt', '/storage/a.txt'));

    await user.click(screen.getByRole('checkbox', { name: 'Select b.txt' }));
    expect(screen.getByRole('button', { name: 'Download selected' })).not.toHaveTextContent('Download');
  });

  it('a long press does not open the system context menu', async () => {
    serveFs({ '/sdcard': [entry('a.txt')] });
    const user = userEvent.setup();
    render(<FilesTab peers={new Map()} selectedDeviceId="phone" />);
    await user.click(await screen.findByRole('button', { name: 'Open Internal storage' }));
    const row = await screen.findByRole('button', { name: /^a\.txt/ });
    const event = createEvent.contextMenu(row);
    fireEvent(row, event);
    expect(event.defaultPrevented).toBe(true);
  });

  it("opens images in Link's own viewer, with the device's full-size picture, and swipes between them", async () => {
    // The phone's page cannot read the loopback stream, so small photos (no preview wanted) come as the
    // device's largest rendering, not the stream URL, and nothing goes to the gallery app.
    serveFs({ '/sdcard': [entry('p.jpg'), entry('q.jpg')] });
    fakeLink.setMobile(true);
    fakeLink.mock('fsThumbnail').mockResolvedValue('data:image/jpeg;base64,AA==');
    URL.createObjectURL = vi.fn(() => 'blob:full');
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, blob: async () => new Blob(['img']) })));
    const user = userEvent.setup();
    render(<FilesTab peers={new Map()} selectedDeviceId="phone" />);
    await user.click(await screen.findByRole('button', { name: 'Open Internal storage' }));
    await user.click(await screen.findByRole('button', { name: /^p.jpg/ }));
    const viewer = await screen.findByRole('dialog', { name: 'p.jpg' });
    await waitFor(() => expect(screen.getByRole('img', { name: 'p.jpg' })).toHaveAttribute('src', 'blob:full'));
    expect(fakeLink.mock('fsThumbnail')).toHaveBeenCalledWith('phone', '/sdcard/p.jpg', 1000, 1_700_000_000_000, 4096);
    expect(fakeLink.mock('openExternal')).not.toHaveBeenCalled();

    fireEvent.touchStart(viewer, { touches: [{ clientX: 300, clientY: 200 }] });
    fireEvent.touchEnd(viewer, { changedTouches: [{ clientX: 100, clientY: 210 }] });
    expect(await screen.findByRole('dialog', { name: 'q.jpg' })).toBeInTheDocument();
    vi.unstubAllGlobals();
  });
});

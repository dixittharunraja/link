// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import RecentPhotos from './RecentPhotos';
import type { RecentPhoto } from '../types/link';
import { fakeLink } from '../test/fakeLink';

const photo = (i: number): RecentPhoto => ({ path: `/DCIM/IMG_${i}.jpg`, name: `IMG_${i}.jpg`, size: 2048, modified: 1000 - i });

/** An IntersectionObserver whose tiles come into view as soon as they are observed. */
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

beforeEach(() => {
  window.IntersectionObserver = VisibleObserver as unknown as typeof IntersectionObserver;
});
afterEach(() => {
  window.IntersectionObserver = OriginalObserver;
  vi.useRealTimers();
});

async function expand(user: ReturnType<typeof userEvent.setup>) {
  const toggle = screen.getByRole('button', { name: /Recent photos/ });
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await user.click(toggle);
  expect(toggle).toHaveAttribute('aria-expanded', 'true');
}

describe('RecentPhotos', () => {
  it('renders nothing when the platform cannot list photos', () => {
    fakeLink.unsupport('recentPhotos');
    const { container } = render(<RecentPhotos deviceId="phone" />);
    expect(container).toBeEmptyDOMElement();
  });

  it('fetches nothing until opened, then shows tiles with their thumbnails', async () => {
    fakeLink.mock('getRecentPhotos').mockResolvedValue([photo(1), photo(2)]);
    fakeLink.mock('getPhotoThumbnail').mockImplementation(async (_d: string, path: string) => `data:thumb${path}`);
    const user = userEvent.setup();
    render(<RecentPhotos deviceId="phone" />);
    expect(fakeLink.mock('getRecentPhotos')).not.toHaveBeenCalled();
    await expand(user);
    expect(fakeLink.mock('getRecentPhotos')).toHaveBeenCalledWith('phone', 30, undefined);
    const tile = await screen.findByRole('button', { name: 'Open IMG_1.jpg' });
    await waitFor(() => expect(tile.querySelector('img')).toHaveAttribute('src', 'data:thumb/DCIM/IMG_1.jpg'));
    expect(screen.queryByRole('button', { name: 'More' })).not.toBeInTheDocument();
  });

  it('pages older photos with More, skipping duplicates', async () => {
    const first = Array.from({ length: 30 }, (_, i) => photo(i));
    fakeLink.mock('getRecentPhotos').mockResolvedValueOnce(first).mockResolvedValueOnce([photo(29), photo(30)]);
    fakeLink.mock('getPhotoThumbnail').mockRejectedValue('nope');
    const user = userEvent.setup();
    render(<RecentPhotos deviceId="phone" />);
    await expand(user);
    await user.click(await screen.findByRole('button', { name: 'More' }));
    expect(await screen.findByRole('button', { name: 'Open IMG_30.jpg' })).toBeInTheDocument();
    expect(fakeLink.mock('getRecentPhotos')).toHaveBeenLastCalledWith('phone', 30, first[29].modified);
    expect(screen.getAllByRole('button', { name: /^Open IMG_29\.jpg$/ })).toHaveLength(1);
    expect(screen.getAllByText('No preview').length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'More' })).not.toBeInTheDocument();
  });

  it('shows an empty state, and a readable reason when file access is off', async () => {
    fakeLink.mock('getRecentPhotos').mockResolvedValueOnce([]).mockRejectedValueOnce('Permission denied: fileaccess');
    const user = userEvent.setup();
    render(<RecentPhotos deviceId="phone" />);
    await expand(user);
    expect(await screen.findByText('No photos found on this phone.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('File access is switched off for this device');
  });

  it('opens, saves and copies a photo, reporting progress and failures', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fakeLink.mock('getRecentPhotos').mockResolvedValue([photo(1)]);
    fakeLink.mock('fsPickSavePath').mockResolvedValueOnce(null).mockResolvedValueOnce('C:/IMG_1.jpg').mockResolvedValueOnce('C:/IMG_1.jpg');
    fakeLink.mock('fsDownloadFile').mockResolvedValueOnce(true).mockRejectedValueOnce('disk full');
    fakeLink.mock('copyPhotoToClipboard').mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('busy'));
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<RecentPhotos deviceId="phone" />);
    await expand(user);
    const status = () => screen.getByText((_c, el) => el?.getAttribute('aria-live') === 'polite');

    // A photo opens in Link's viewer, not in another app.
    await user.click(await screen.findByRole('button', { name: 'Open IMG_1.jpg' }));
    expect(screen.getByRole('dialog', { name: 'IMG_1.jpg' })).toBeInTheDocument();
    expect(fakeLink.mock('fsOpenDocument')).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Save IMG_1.jpg' }));
    expect(fakeLink.mock('fsDownloadFile')).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Save IMG_1.jpg' }));
    await waitFor(() => expect(status()).toHaveTextContent('Saved IMG_1.jpg'));
    expect(fakeLink.mock('fsDownloadFile')).toHaveBeenCalledWith('phone', '/DCIM/IMG_1.jpg', 'C:/IMG_1.jpg');
    await user.click(screen.getByRole('button', { name: 'Save IMG_1.jpg' }));
    await waitFor(() => expect(status()).toHaveTextContent('Could not save IMG_1.jpg: disk full'));

    await user.click(screen.getByRole('button', { name: 'Copy IMG_1.jpg' }));
    await waitFor(() => expect(status()).toHaveTextContent('Copied IMG_1.jpg to the clipboard'));
    await user.click(screen.getByRole('button', { name: 'Copy IMG_1.jpg' }));
    await waitFor(() => expect(status()).toHaveTextContent('Could not copy IMG_1.jpg: busy'));

    // The status line clears itself.
    await act(async () => { await vi.advanceTimersByTimeAsync(4100); });
    expect(status()).toBeEmptyDOMElement();
  });

});

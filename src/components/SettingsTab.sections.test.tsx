// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { fakeLink } from '../test/fakeLink';
import Toaster from './shared/Toaster';
import { dismissToast, getToasts } from '../utils/toast';
import type { UpdateCheckResult } from '../utils/updater';
import SettingsTab from './SettingsTab';

// The sections SettingsTab.test.tsx does not reach: renaming, the virtual webcam, the H.264 component, the
// blocklist dialog and the update check. The camera manager and the release check are replaced, since they
// stand for native and network work.
const camera = vi.hoisted(() => ({
  snapshot: {
    supported: true,
    virtualEnabled: false,
    virtualError: null as string | null,
    cameraName: 'Link Camera',
    phones: [] as { id: string; name: string }[],
    preferredPhone: '',
    activePhone: '',
  },
  setVirtualEnabled: vi.fn(() => Promise.resolve()),
  setPreferredPhone: vi.fn(),
}));
vi.mock('../utils/cameraManager', () => ({
  cameraManager: { setVirtualEnabled: camera.setVirtualEnabled, setPreferredPhone: camera.setPreferredPhone },
  useCameraManager: () => camera.snapshot,
}));

const updates = vi.hoisted(() => ({ check: vi.fn<() => Promise<UpdateCheckResult>>() }));
vi.mock('../utils/updater', () => ({ checkForUpdates: updates.check, CURRENT_VERSION: '1.0.0' }));

function renderSettings(props: Partial<React.ComponentProps<typeof SettingsTab>> = {}) {
  const onRename = vi.fn(() => Promise.resolve());
  render(
    <>
      <SettingsTab
        deviceName="Desk PC"
        deviceId="me"
        onRename={onRename}
        theme="dark"
        onThemeToggle={vi.fn()}
        onRequestMobilePermission={vi.fn()}
        {...props}
      />
      <Toaster />
    </>,
  );
  return { onRename };
}

beforeEach(() => {
  camera.snapshot = {
    supported: true,
    virtualEnabled: false,
    virtualError: null,
    cameraName: 'Link Camera',
    phones: [],
    preferredPhone: '',
    activePhone: '',
  };
});

afterEach(() => {
  getToasts().forEach((item) => dismissToast(item.id));
});

describe('SettingsTab renaming', () => {
  it('saves a trimmed name and leaves edit mode', async () => {
    const user = userEvent.setup();
    const { onRename } = renderSettings();
    await user.click(screen.getByRole('button', { name: 'Rename this device' }));
    const input = screen.getByRole('textbox', { name: 'Device name' });
    await user.clear(input);
    await user.type(input, '  Studio PC  ');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(onRename).toHaveBeenCalledWith('Studio PC');
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Device name' })).not.toBeInTheDocument());
  });

  it('will not save an empty name, and Cancel keeps the old one', async () => {
    const user = userEvent.setup();
    const { onRename } = renderSettings();
    await user.click(screen.getByRole('button', { name: 'Rename this device' }));
    await user.clear(screen.getByRole('textbox', { name: 'Device name' }));
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onRename).not.toHaveBeenCalled();
    expect(screen.getByText('Desk PC')).toBeInTheDocument();
  });

  it('saves with Enter and backs out with Escape', async () => {
    const user = userEvent.setup();
    const { onRename } = renderSettings();
    await user.click(screen.getByRole('button', { name: 'Rename this device' }));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('textbox', { name: 'Device name' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Rename this device' }));
    await user.type(screen.getByRole('textbox', { name: 'Device name' }), '2{Enter}');
    expect(onRename).toHaveBeenCalledWith('Desk PC2');
  });

  it('says why when the rename is refused', async () => {
    const user = userEvent.setup();
    renderSettings({ onRename: () => Promise.reject(new Error('name taken')) });
    await user.click(screen.getByRole('button', { name: 'Rename this device' }));
    await user.type(screen.getByRole('textbox', { name: 'Device name' }), 'x');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Could not rename this device: name taken')).toBeInTheDocument();
  });
});

describe('SettingsTab startup switches', () => {
  it('reports the desktop startup switches to the app', async () => {
    const user = userEvent.setup();
    const onOpenAtLoginToggle = vi.fn();
    const onScreensaverInhibitToggle = vi.fn();
    renderSettings({ openAtLogin: false, screensaverInhibitEnabled: true, onOpenAtLoginToggle, onScreensaverInhibitToggle });
    const switches = screen.getAllByRole('switch');
    // Open at login comes first, then keep awake.
    await user.click(switches[0]);
    expect(onOpenAtLoginToggle).toHaveBeenCalledWith(true);
    await user.click(switches[1]);
    expect(onScreensaverInhibitToggle).toHaveBeenCalledWith(false);
  });

  it('shows Tailscale as running with its address once remote access is on', async () => {
    fakeLink.mock('getRemoteTailscaleEnabled').mockResolvedValue(true);
    fakeLink.mock('getTailscaleStatus').mockResolvedValue({ running: true, ip: '100.64.0.7' });
    renderSettings();
    expect(await screen.findByText('Ready')).toBeInTheDocument();
    expect(screen.getByText(/Running on this PC \(100\.64\.0\.7\)/)).toBeInTheDocument();
  });

  it('asks for a server when Connect over the internet is on and the build has none', async () => {
    fakeLink.mock('getInternetConnect').mockResolvedValue({ enabled: true, server: '', defaultServer: '' });
    renderSettings();
    expect(await screen.findByText(/Enter the address of a server/)).toBeInTheDocument();
  });

  it('saves a server of the user\u2019s own', async () => {
    const user = userEvent.setup();
    fakeLink.mock('getInternetConnect').mockResolvedValue({ enabled: true, server: '', defaultServer: 'wss://link.example.com' });
    const set = fakeLink.mock('setInternetServer').mockResolvedValue(undefined);
    renderSettings();
    expect(await screen.findByText(/^Link\u2019s server\. You can run your own/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Change server' }));
    await user.type(screen.getByRole('textbox', { name: 'Server' }), 'wss://mine.example.org{Enter}');
    expect(set).toHaveBeenCalledWith('wss://mine.example.org');
    expect(await screen.findByText('wss://mine.example.org')).toBeInTheDocument();
  });

  it('turns Connect over the internet on', async () => {
    const user = userEvent.setup();
    fakeLink.mock('getInternetConnect').mockResolvedValue({ enabled: false, server: '', defaultServer: 'wss://link.example.com' });
    const set = fakeLink.mock('setInternetConnect').mockResolvedValue(undefined);
    renderSettings();
    await user.click(await screen.findByRole('switch', { name: /Connect over the internet/ }));
    expect(set).toHaveBeenCalledWith(true);
  });

  it('words the Tailscale status for a phone', async () => {
    fakeLink.mock('getRemoteTailscaleEnabled').mockResolvedValue(true);
    fakeLink.mock('getTailscaleStatus').mockResolvedValue({ running: false, ip: null });
    renderSettings({ isMobile: true });
    expect(await screen.findByText('Not running')).toBeInTheDocument();
  });
});

describe('SettingsTab virtual webcam', () => {
  it('turns the webcam on through the camera manager', async () => {
    const user = userEvent.setup();
    renderSettings();
    expect(screen.getByText(/Shows a connected phone as the camera “Link Camera”/)).toBeInTheDocument();
    const row = screen.getByText('Phone as virtual webcam').closest('.card');
    if (!(row instanceof HTMLElement)) throw new Error('no webcam card');
    await user.click(within(row).getByRole('switch'));
    expect(camera.setVirtualEnabled).toHaveBeenCalledWith(true);
  });

  it('explains when no phone can be the camera', () => {
    camera.snapshot = { ...camera.snapshot, virtualEnabled: true };
    renderSettings();
    expect(screen.getByText(/No connected phone has “Allow camera as webcam” turned on/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Phone to use:/ })).toBeDisabled();
  });

  it('names the phone in use and pins another one', async () => {
    const user = userEvent.setup();
    camera.snapshot = {
      ...camera.snapshot,
      virtualEnabled: true,
      phones: [{ id: 'p1', name: 'Pixel' }, { id: 'p2', name: 'Galaxy' }],
      activePhone: 'p1',
      virtualError: 'Camera driver is busy',
    };
    renderSettings();
    expect(screen.getByText('Using Pixel. Only one phone can be the camera at a time.')).toBeInTheDocument();
    expect(screen.getByText('Camera driver is busy')).toHaveAttribute('role', 'alert');
    await user.click(screen.getByRole('button', { name: /^Phone to use:/ }));
    await user.click(screen.getByRole('option', { name: 'Galaxy' }));
    expect(camera.setPreferredPhone).toHaveBeenCalledWith('p2');
  });

  it('keeps a pinned phone that is not connected in the list', async () => {
    const user = userEvent.setup();
    camera.snapshot = { ...camera.snapshot, virtualEnabled: true, phones: [{ id: 'p1', name: 'Pixel' }], preferredPhone: 'gone' };
    renderSettings();
    await user.click(screen.getByRole('button', { name: /^Phone to use:/ }));
    expect(screen.getAllByRole('option')).toHaveLength(3);
  });

  it('is not offered on a phone or where the webcam is not installed', () => {
    camera.snapshot = { ...camera.snapshot, supported: false };
    renderSettings();
    expect(screen.queryByText('Virtual webcam')).not.toBeInTheDocument();
  });
});

describe('SettingsTab H.264 component', () => {
  it('shows an installed component', async () => {
    fakeLink.mock('h264Status').mockResolvedValue({ supported: true, installed: true });
    renderSettings();
    expect(await screen.findByText('Installed')).toBeInTheDocument();
  });

  it('downloads a missing component and then shows it installed', async () => {
    const user = userEvent.setup();
    fakeLink.mock('h264Status')
      .mockResolvedValueOnce({ supported: true, installed: false })
      .mockResolvedValue({ supported: true, installed: true });
    renderSettings();
    await user.click(await screen.findByRole('button', { name: 'Download the H.264 video component' }));
    expect(fakeLink.mock('h264Install')).toHaveBeenCalled();
    expect(await screen.findByText('Installed')).toBeInTheDocument();
  });

  it('says so when the download fails and lets it be tried again', async () => {
    const user = userEvent.setup();
    fakeLink.mock('h264Status').mockResolvedValue({ supported: true, installed: false });
    fakeLink.mock('h264Install').mockRejectedValue(new Error('offline'));
    renderSettings();
    await user.click(await screen.findByRole('button', { name: 'Download the H.264 video component' }));
    expect(await screen.findByText('offline')).toHaveAttribute('role', 'alert');
    expect(screen.getByRole('button', { name: 'Download the H.264 video component' })).toBeEnabled();
  });

  it('is not asked about on a phone', () => {
    fakeLink.mock('h264Status').mockResolvedValue({ supported: true, installed: false });
    renderSettings({ isMobile: true });
    // A phone never asks: the component is only used by the PC's encoder and webcam.
    expect(fakeLink.mock('h264Status')).not.toHaveBeenCalled();
    expect(screen.queryByText('H.264 video component')).not.toBeInTheDocument();
  });
});

describe('SettingsTab blocklist', () => {
  it('lists blocked devices and addresses and unblocks one', async () => {
    const user = userEvent.setup();
    fakeLink.mock('getBlocklist').mockResolvedValue([
      { id: 'd1', label: 'Old Phone', type: 'device', deviceType: 'phone' },
      { id: '10.0.0.9', label: '10.0.0.9', type: 'ip' },
    ]);
    fakeLink.mock('unblockDevice').mockResolvedValue([{ id: '10.0.0.9', label: '10.0.0.9', type: 'ip' }]);
    renderSettings();
    await user.click(screen.getByRole('button', { name: 'Manage blocklist' }));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText('Old Phone')).toBeInTheDocument();
    expect(within(dialog).getByText('Mobile device')).toBeInTheDocument();
    expect(within(dialog).getByText('Blocked IP')).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Unblock Old Phone' }));
    expect(fakeLink.mock('unblockDevice')).toHaveBeenCalledWith('d1');
    await waitFor(() => expect(within(dialog).queryByText('Old Phone')).not.toBeInTheDocument());
  });

  it('shows an empty list, and closes on Escape', async () => {
    const user = userEvent.setup();
    renderSettings();
    await user.click(screen.getByRole('button', { name: 'Manage blocklist' }));
    expect(await screen.findByText(/Nothing is blocked/)).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('offers a retry when the list cannot load', async () => {
    const user = userEvent.setup();
    fakeLink.mock('getBlocklist').mockRejectedValueOnce(new Error('store locked')).mockResolvedValue([]);
    renderSettings();
    await user.click(screen.getByRole('button', { name: 'Manage blocklist' }));
    expect(await screen.findByText('Could not load the blocklist: store locked')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(/Nothing is blocked/)).toBeInTheDocument();
  });

  it('toasts a failed unblock and keeps the entry', async () => {
    const user = userEvent.setup();
    fakeLink.mock('getBlocklist').mockResolvedValue([{ id: '10.0.0.9', label: '10.0.0.9', type: 'ip' }]);
    fakeLink.mock('unblockDevice').mockRejectedValue(new Error('denied'));
    renderSettings();
    await user.click(screen.getByRole('button', { name: 'Manage blocklist' }));
    await user.click(await screen.findByRole('button', { name: 'Unblock 10.0.0.9' }));
    expect(await screen.findByText('Could not unblock: denied')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Unblock 10.0.0.9' })).toBeInTheDocument();
  });
});

describe('SettingsTab update check', () => {
  const release = (names: string[]): UpdateCheckResult => ({
    hasUpdate: true,
    currentVersion: '1.0.0',
    latestVersion: '1.1.0',
    release: {
      version: '1.1.0',
      name: 'Link 1.1.0',
      body: 'Fixes',
      htmlUrl: 'https://example.invalid/release',
      publishedAt: '2026-01-01T00:00:00Z',
      assets: names.map((name) => ({ name, size: 2048, browser_download_url: `https://example.invalid/${name}` })),
    },
  });

  it('says when this is the latest version', async () => {
    const user = userEvent.setup();
    updates.check.mockResolvedValue({ hasUpdate: false, currentVersion: '1.0.0', latestVersion: '1.0.0' });
    renderSettings();
    await user.click(screen.getByRole('button', { name: 'Check for updates' }));
    const dialog = await screen.findByRole('dialog', { name: 'Software update' });
    expect(within(dialog).getByText('You’re up to date!')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'OK' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('opens the desktop installer of a newer release', async () => {
    const user = userEvent.setup();
    updates.check.mockResolvedValue(release(['link.apk', 'Link_1.1.0_x64-setup.exe']));
    renderSettings();
    await user.click(screen.getByRole('button', { name: 'Check for updates' }));
    const dialog = await screen.findByRole('dialog', { name: 'Software update' });
    expect(within(dialog).getByText('A new version is available!')).toBeInTheDocument();
    expect(within(dialog).getByText('Link_1.1.0_x64-setup.exe')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Download update' }));
    expect(fakeLink.mock('openExternal')).toHaveBeenCalledWith('https://example.invalid/Link_1.1.0_x64-setup.exe');
    expect(await within(dialog).findByText('Download opened in your browser or package installer.')).toBeInTheDocument();
  });

  it('offers the phone APK on a phone, and the release page when nothing fits', async () => {
    const user = userEvent.setup();
    updates.check.mockResolvedValue(release(['link.apk']));
    renderSettings({ isMobile: true });
    await user.click(screen.getByRole('button', { name: 'Check for updates' }));
    let dialog = await screen.findByRole('dialog', { name: 'Software update' });
    await user.click(within(dialog).getByRole('button', { name: 'Download APK' }));
    expect(fakeLink.mock('openExternal')).toHaveBeenLastCalledWith('https://example.invalid/link.apk');
    await user.click(within(dialog).getByRole('button', { name: 'Later' }));

    updates.check.mockResolvedValue(release(['notes.txt']));
    await user.click(screen.getByRole('button', { name: 'Check for updates' }));
    dialog = await screen.findByRole('dialog', { name: 'Software update' });
    await user.click(within(dialog).getByRole('button', { name: 'Download APK' }));
    expect(fakeLink.mock('openExternal')).toHaveBeenLastCalledWith('https://example.invalid/release');
  });

  async function openUpdate(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole('button', { name: 'Check for updates' }));
    return screen.findByRole('dialog', { name: 'Software update' });
  }

  /** Opens the update dialog on a PC and presses its download button. */
  async function downloadFromUpdate(user: ReturnType<typeof userEvent.setup>) {
    renderSettings();
    const dialog = await openUpdate(user);
    await user.click(within(dialog).getByRole('button', { name: 'Download update' }));
    return dialog;
  }

  it('says the download opened only once the system has opened it', async () => {
    const user = userEvent.setup();
    let resolveOpen: (value: { method: 'browser' }) => void = () => {};
    fakeLink.mock('openExternal').mockImplementation(
      () => new Promise((resolve) => {
        resolveOpen = resolve;
      }),
    );
    updates.check.mockResolvedValue(release(['Link_1.1.0_x64-setup.exe']));
    const dialog = await downloadFromUpdate(user);
    expect(within(dialog).getByRole('status')).toHaveTextContent('Starting download…');
    expect(within(dialog).getByRole('button', { name: 'Downloading…' })).toBeDisabled();
    resolveOpen({ method: 'browser' });
    expect(await within(dialog).findByText('Download opened in your browser or package installer.')).toHaveAttribute('role', 'status');
    expect(within(dialog).getByRole('button', { name: 'Download update' })).toBeEnabled();
  });

  it('shows why the download could not start when the system refuses it', async () => {
    const user = userEvent.setup();
    fakeLink.mock('openExternal').mockRejectedValue(new Error('not allowed'));
    updates.check.mockResolvedValue(release(['Link_1.1.0_x64-setup.exe']));
    const dialog = await downloadFromUpdate(user);
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Could not start the download: not allowed');
    expect(within(dialog).queryByText('Download opened in your browser or package installer.')).not.toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Download update' })).toBeEnabled();
  });

  it('never picks a Linux package on the desktop: it opens the release page instead', async () => {
    const user = userEvent.setup();
    updates.check.mockResolvedValue(release(['link_1.1.0_amd64.deb', 'link.apk']));
    renderSettings();
    const dialog = await openUpdate(user);
    expect(within(dialog).queryByText(/Package:/)).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Download update' }));
    expect(fakeLink.mock('openExternal')).toHaveBeenCalledWith('https://example.invalid/release');
    expect(fakeLink.mock('openExternal')).not.toHaveBeenCalledWith('https://example.invalid/link_1.1.0_amd64.deb');
    expect(await within(dialog).findByText('Release page opened in your browser.')).toBeInTheDocument();
  });

  it('reports a release page that could not be opened', async () => {
    const user = userEvent.setup();
    fakeLink.mock('openExternal').mockRejectedValue(new Error('blocked'));
    updates.check.mockResolvedValue(release(['notes.txt']));
    const dialog = await downloadFromUpdate(user);
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Could not open the release page: blocked');
  });

  it('does nothing when a release has neither a fitting file nor a page', async () => {
    const user = userEvent.setup();
    const result = release(['notes.txt']);
    if (result.release) result.release.htmlUrl = '';
    updates.check.mockResolvedValue(result);
    const dialog = await downloadFromUpdate(user);
    expect(fakeLink.mock('openExternal')).not.toHaveBeenCalled();
    expect(within(dialog).queryByRole('status')).not.toBeInTheDocument();
  });

  it('shows an error the check itself reported, with the current version', async () => {
    const user = userEvent.setup();
    updates.check.mockResolvedValue({ hasUpdate: false, currentVersion: '1.0.0', latestVersion: '', error: 'Rate limited' });
    renderSettings();
    const dialog = await openUpdate(user);
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Rate limited');
    expect(within(dialog).getByText('v1.0.0')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('toasts a failed check', async () => {
    const user = userEvent.setup();
    updates.check.mockRejectedValue(new Error('no network'));
    renderSettings();
    await user.click(screen.getByRole('button', { name: 'Check for updates' }));
    expect(await screen.findByText('Could not check for updates: no network')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Check for updates' })).toBeEnabled();
  });
});

describe('SettingsTab Android permissions', () => {
  it('toasts when the app settings page cannot be opened', async () => {
    const user = userEvent.setup();
    fakeLink.mock('openAppSettings').mockRejectedValue(new Error('no activity'));
    renderSettings({ isMobile: true, mobilePermissions: { contacts: 'granted' } });
    await user.click(screen.getByRole('switch', { name: 'Contacts' }));
    expect(await screen.findByText('Could not open the app settings: no activity')).toBeInTheDocument();
  });

  it('spreads the theme choice across the row on a phone', () => {
    renderSettings({ isMobile: true });
    expect(screen.getByRole('radiogroup', { name: 'Theme' })).toHaveClass('set-segmented-fill');
  });
});

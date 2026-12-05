// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from './App';
import { fakeLink } from './test/fakeLink';
import { makeConnected } from './test/peers';

// The window API needs the native runtime; the title bar only needs it to exist.
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({
    isMaximized: () => Promise.resolve(false),
    onResized: () => Promise.resolve(() => {}),
  }),
}));

// A tab that throws on demand, to exercise the error boundary around the tabs.
const tab = vi.hoisted(() => ({ fail: false }));
vi.mock('./components/NotificationsTab', () => ({
  default: () => {
    if (tab.fail) throw new Error('Notifications blew up');
    return <p>No notifications yet</p>;
  },
}));

// The full-screen viewers are tested on their own; here they are stand-ins that show what App opened them with.
interface OverlayStubProps {
  deviceId: string;
  deviceName?: string;
  hostDeviceType?: string;
  secondScreen?: boolean;
  onClose: () => void;
}
const overlayStub = (label: string) => ({
  default: (props: OverlayStubProps) => (
    <div role="region" aria-label={label}>
      <span>{[props.deviceId, props.deviceName, props.hostDeviceType, props.secondScreen ? 'second' : ''].filter(Boolean).join('|')}</span>
      <button type="button" onClick={props.onClose}>close {label}</button>
    </div>
  ),
});
vi.mock('./components/RemoteControlViewer', () => overlayStub('viewer'));
vi.mock('./components/CameraViewer', () => overlayStub('camera'));
vi.mock('./components/WalkieTalkieTab', () => ({ default: () => <p>Walkie channel</p> }));

beforeEach(() => {
  tab.fail = false;
  sessionStorage.clear();
  window.history.replaceState(null, '', '#devices');
  localStorage.setItem('onboarding-completed', 'true');
});

const nav = () => screen.getByRole('navigation', { name: 'Main menu' });

describe('App on the desktop', () => {
  it('shows setup on first run, then remembers it was completed', async () => {
    localStorage.removeItem('onboarding-completed');
    const user = userEvent.setup();
    render(<App />);
    const next = () => document.getElementById('onboarding-next-btn') as HTMLElement;
    await waitFor(() => expect(next()).not.toBeNull());
    for (let i = 0; i < 4; i++) await user.click(next());
    expect(document.getElementById('onboarding-next-btn')).toBeNull();
    expect(localStorage.getItem('onboarding-completed')).toBe('true');
  });

  it('skips setup once completed and opens on the Connections page', async () => {
    render(<App />);
    expect(await screen.findByRole('main', { name: 'Connections' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Connections' })).toBeInTheDocument();
    expect(document.getElementById('onboarding-next-btn')).toBeNull();
    // The desktop window has its own title bar with window controls.
    expect(await screen.findByRole('group', { name: 'Window controls' })).toBeInTheDocument();
    expect(within(nav()).getByRole('button', { name: 'Shell Commands' })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: /^This PC 192\.168\.1\.10.*this device, online/ })).toBeInTheDocument();
  });

  it('lists paired devices, and marks one online when it connects', async () => {
    fakeLink.mock('getTrustedDevices').mockResolvedValue([{ deviceId: 'p1', deviceName: 'Pixel', lastKnownIp: '10.0.0.4' }]);
    render(<App />);
    expect(await screen.findByRole('button', { name: 'Pixel, Offline. Open controls' })).toBeInTheDocument();
    act(() => fakeLink.emit('onDeviceConnected', makeConnected({ deviceId: 'p1', deviceName: 'Pixel' }), true));
    expect(await screen.findByRole('button', { name: 'Pixel, Connected. Open controls' })).toBeInTheDocument();
    act(() => fakeLink.emit('onDeviceConnected', makeConnected({ deviceId: 'pc2', deviceName: 'Desk', deviceType: 'desktop' }), true));
    expect(await screen.findByRole('button', { name: 'Desk, Connected. Open controls' })).toBeInTheDocument();
    act(() => fakeLink.emit('onDeviceDisconnected', 'p1'));
    expect(await screen.findByRole('button', { name: 'Pixel, Offline. Open controls' })).toBeInTheDocument();
    act(() => fakeLink.emit('onDeviceRenamed', 'pc2', 'Desk 2'));
    expect(await screen.findByRole('button', { name: 'Desk 2, Connected. Open controls' })).toBeInTheDocument();
    act(() => fakeLink.emit('onUnpaired', 'pc2'));
    await waitFor(() => expect(screen.queryByRole('button', { name: /Desk 2/ })).not.toBeInTheDocument());
  });

  it('opens a device panel and runs an action from it', async () => {
    const user = userEvent.setup();
    render(<App />);
    act(() =>
      fakeLink.emit(
        'onDeviceConnected',
        makeConnected({ deviceId: 'p1', deviceName: 'Pixel', incomingCapabilities: ['link.findmydevice.request'] }),
        true,
      ),
    );
    await user.click(await screen.findByRole('button', { name: 'Pixel, Connected. Open controls' }));
    const panel = await screen.findByRole('dialog', { name: 'Pixel' });
    await user.click(within(panel).getByRole('button', { name: 'Ring' }));
    expect(fakeLink.mock('sendFindMyDevice')).toHaveBeenCalledWith('p1');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: 'Pixel' })).not.toBeInTheDocument();
  });

  it('asks before accepting an incoming pair request, then says the device is connected', async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole('main');
    act(() => fakeLink.emit('onIncomingPairRequest', 'newdevice1', 'Tablet', 'phone', '135790', false));
    expect(await screen.findByText('135790')).toBeInTheDocument();
    expect(screen.getByText(/Tablet wants to join your trusted pool/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Codes match, pair' }));
    expect(fakeLink.mock('acceptPairing')).toHaveBeenCalledWith('newdevice1');
    expect(screen.queryByText('135790')).not.toBeInTheDocument();

    act(() => fakeLink.emit('onDeviceConnected', makeConnected({ deviceId: 'newdevice1', deviceName: 'Tablet', trusted: false }), false));
    act(() => fakeLink.emit('onPairingSuccessful', 'newdevice1'));
    const info = await screen.findByRole('dialog', { name: 'Device connected' });
    expect(info).toHaveTextContent('Tablet is now connected.');
    await user.click(within(info).getByRole('button', { name: 'Got it' }));
    expect(screen.queryByRole('dialog', { name: 'Device connected' })).not.toBeInTheDocument();
  });

  it('declines a pair request, and a failed pairing is explained', async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole('main');
    act(() => fakeLink.emit('onIncomingPairRequest', 'stranger01', 'Unknown', undefined, '111222', false));
    await user.click(await screen.findByRole('button', { name: 'They don’t match' }));
    expect(fakeLink.mock('rejectPairing')).toHaveBeenCalledWith('stranger01', false);
    expect(screen.queryByText('111222')).not.toBeInTheDocument();

    act(() => fakeLink.emit('onPairingFailed', 'stranger01', 'Timed out', 'unreachable'));
    expect(await screen.findByRole('dialog', { name: 'Pairing failed' })).toHaveTextContent('Pairing with stranger failed: Timed out');
  });

  it('pairs with a nearby device and shows the code to compare', async () => {
    const user = userEvent.setup();
    fakeLink.mock('getDiscoveredDevices').mockResolvedValue([{ deviceId: 'near1', deviceName: 'Neighbour', deviceType: 'phone' }]);
    render(<App />);
    await user.click(await screen.findByRole('button', { name: '+ Add device' }));
    await user.click(await screen.findByRole('button', { name: 'Pair with Neighbour' }));
    expect(fakeLink.mock('requestPairing')).toHaveBeenCalledWith('near1');
    const dialog = await screen.findByRole('dialog', { name: 'Pairing with near1' });
    expect(dialog).toHaveTextContent('123456');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel pairing' }));
    expect(fakeLink.mock('cancelPairing')).toHaveBeenCalledWith('near1');
  });

  it('switches pages from the menu and marks the current one', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(within(nav()).getByRole('button', { name: 'Shell Commands' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Shell Commands' })).toBeInTheDocument();
    expect(within(nav()).getByRole('button', { name: 'Shell Commands' })).toHaveAttribute('aria-current', 'page');
    expect(window.location.hash).toBe('#commands');
    await user.click(within(nav()).getByRole('button', { name: 'Notifications' }));
    expect(await screen.findByText('No notifications yet')).toBeInTheDocument();
    expect(screen.getByRole('main', { name: 'Notifications' })).toBeInTheDocument();
  });

  it('catches a page that throws, and recovers on Try again or another page', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    tab.fail = true;
    const user = userEvent.setup();
    render(<App />);
    await user.click(within(nav()).getByRole('button', { name: 'Notifications' }));
    const alert = (await screen.findByText('Something went wrong')).closest('[role="alert"]') as HTMLElement;
    expect(alert).toHaveTextContent('Something went wrong');
    expect(alert).toHaveTextContent('Notifications blew up');
    // The rest of the app keeps working.
    expect(nav()).toBeInTheDocument();

    await user.click(within(nav()).getByRole('button', { name: 'Connections' }));
    expect(await screen.findByText('No devices paired yet')).toBeInTheDocument();
    expect(screen.queryByText('Something went wrong')).not.toBeInTheDocument();

    await user.click(within(nav()).getByRole('button', { name: 'Notifications' }));
    expect(await screen.findByText('Something went wrong')).toBeInTheDocument();
    tab.fail = false;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('No notifications yet')).toBeInTheDocument();
  });

  it('rings full-screen when a paired device uses Find My Device', async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole('main');
    act(() => fakeLink.emit('onFindMyDeviceTriggered', 'p1'));
    const alert = await screen.findByRole('alertdialog', { name: 'This device is ringing' });
    await user.click(within(alert).getByRole('button', { name: 'Stop ringing' }));
    expect(fakeLink.mock('stopRingingLocal')).toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  });

  it('restores the page from the address on reload', async () => {
    window.history.replaceState(null, '', '#commands');
    render(<App />);
    expect(await screen.findByRole('heading', { level: 1, name: 'Shell Commands' })).toBeInTheDocument();
  });

  it('opens the camera and the remote control viewer from a phone panel, and closes them', async () => {
    const user = userEvent.setup();
    render(<App />);
    act(() =>
      fakeLink.emit('onDeviceConnected', makeConnected({ deviceId: 'p1', deviceName: 'Pixel', incomingCapabilities: ['link.remotecontrol.signal'] }), true),
    );
    const openPanelTools = async () => {
      await user.click(await screen.findByRole('button', { name: 'Pixel, Connected. Open controls' }));
      return within(await screen.findByRole('group', { name: 'Tools' }));
    };

    await user.click((await openPanelTools()).getByRole('button', { name: 'Camera' }));
    expect(screen.queryByRole('dialog', { name: 'Pixel' })).not.toBeInTheDocument();
    expect(await screen.findByRole('region', { name: 'camera' })).toHaveTextContent('p1|Pixel');
    await user.click(screen.getByRole('button', { name: 'close camera' }));
    expect(screen.queryByRole('region', { name: 'camera' })).not.toBeInTheDocument();

    await user.click((await openPanelTools()).getByRole('button', { name: 'Remote control' }));
    const viewer = await screen.findByRole('region', { name: 'viewer' });
    expect(viewer).toHaveTextContent('p1|Pixel|phone');
    expect(viewer).not.toHaveTextContent('second');
    await user.click(screen.getByRole('button', { name: 'close viewer' }));
    expect(screen.queryByRole('region', { name: 'viewer' })).not.toBeInTheDocument();
  });

  it('opens Walkie Talkie from the Tools page and closes it again', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(within(nav()).getByRole('button', { name: 'Tools' }));
    expect(screen.queryByRole('dialog', { name: 'Walkie Talkie' })).not.toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Walkie Talkie' }));
    const dialog = await screen.findByRole('dialog', { name: 'Walkie Talkie' });
    expect(await within(dialog).findByText('Walkie channel')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog', { name: 'Walkie Talkie' })).not.toBeInTheDocument();
  });

  it('changes the theme from Settings', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(within(nav()).getByRole('button', { name: 'Settings' }));
    // Settings is the largest lazily loaded page; give its first load room on a busy machine.
    await user.click(await screen.findByRole('radio', { name: 'Light' }, { timeout: 4000 }));
    expect(screen.getByRole('radio', { name: 'Light' })).toHaveAttribute('aria-checked', 'true');
    expect(document.documentElement).toHaveAttribute('data-theme', 'light');
    expect(localStorage.getItem('link-theme')).toBe('light');
  });

  it('shows the pointer dot while a paired phone presents to this device, until it stops', async () => {
    const { container } = render(<App />);
    await screen.findByRole('main');
    act(() => fakeLink.emit('onPresenterPositionReceived', 'p1', 0.1, 0.1, false));
    expect(container.querySelector('.ov-dot-layer')).not.toBeNull();
    act(() => fakeLink.emit('onPresenterPositionReceived', 'p1', 0, 0, true));
    expect(container.querySelector('.ov-dot-layer')).toBeNull();
  });

  it('asks before receiving shared files, and rejects them on Reject', async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole('main');
    act(() =>
      fakeLink.emit('onShareOffer', { transferId: 't1', deviceId: 'p1', deviceName: 'Pixel', count: 1, totalSize: 10, names: ['a.txt'] }),
    );
    const dialog = await screen.findByRole('dialog', { name: 'Pixel wants to send you 1 file' });
    await user.click(within(dialog).getByRole('button', { name: 'Reject' }));
    expect(fakeLink.mock('rejectShare')).toHaveBeenCalledWith('t1');
    expect(screen.queryByRole('dialog', { name: 'Pixel wants to send you 1 file' })).not.toBeInTheDocument();
  });

  it('has no device switcher on the Files page when no device shares its files', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(within(nav()).getByRole('button', { name: 'File Explorer' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'File Explorer' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Device to browse/ })).not.toBeInTheDocument();
  });

  it('prefetches the other pages when the app is idle, and stops waiting on unmount', async () => {
    const requestIdleCallback = vi.fn((cb: IdleRequestCallback) => {
      cb({ didTimeout: false, timeRemaining: () => 50 });
      return 7;
    });
    const cancelIdleCallback = vi.fn();
    vi.stubGlobal('requestIdleCallback', requestIdleCallback);
    vi.stubGlobal('cancelIdleCallback', cancelIdleCallback);
    try {
      const { unmount } = render(<App />);
      await screen.findByRole('main');
      expect(requestIdleCallback).toHaveBeenCalledWith(expect.any(Function), { timeout: 5000 });
      unmount();
      expect(cancelIdleCallback).toHaveBeenCalledWith(7);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('falls back to a timer for the prefetch where idle callbacks are missing', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      render(<App />);
      const pending = vi.getTimerCount();
      act(() => vi.advanceTimersByTime(2000));
      expect(vi.getTimerCount()).toBeLessThan(pending);
    } finally {
      vi.useRealTimers();
    }
    expect(await screen.findByRole('main', { name: 'Connections' })).toBeInTheDocument();
  });
});

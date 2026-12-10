// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import React from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ConnectionsTab from './ConnectionsTab';
import { fakeLink } from '../test/fakeLink';
import { makePeer, peerMap } from '../test/peers';
import { getToasts } from '../utils/toast';
import { handleHardwareBack } from '../utils/backNav';
import type { DiscoveredDevice } from '../types/link';
import type { PeerDevice } from '../types/peer';

const qr = vi.hoisted(() => ({
  pairing: vi.fn((..._args: unknown[]) => Promise.resolve('data:image/png;base64,PAIR')),
  link: vi.fn((..._args: unknown[]) => Promise.resolve('data:image/png;base64,LINK')),
}));
vi.mock('../utils/qr', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/qr')>()),
  createPairingQrDataUrl: qr.pairing,
  createLinkQrDataUrl: qr.link,
}));
vi.mock('./RemoteKeyboardOverlay', () => ({
  default: ({ deviceName, onClose }: { deviceName: string; onClose: () => void }) => (
    <div role="region" aria-label={`keyboard for ${deviceName}`}>
      <button type="button" onClick={onClose}>close keyboard</button>
    </div>
  ),
}));

type Props = React.ComponentProps<typeof ConnectionsTab>;

function setup(peers: PeerDevice[], props: Partial<Props> = {}) {
  const handlers = {
    onPair: vi.fn(),
    onToggleRing: vi.fn(),
    onLock: vi.fn(),
    onToggleFlashlight: vi.fn(),
    onToggleDnd: vi.fn(),
    onSpeedTest: vi.fn(),
    onRunCommandTrigger: vi.fn(),
    onUnpair: vi.fn(),
    onSetVolume: vi.fn(),
    onToggleMute: vi.fn(),
    onSetPermission: vi.fn(),
    onConnect: vi.fn(),
    onVisibilityToggle: vi.fn(),
  };
  const utils = render(
    <ConnectionsTab peers={peerMap(...peers)} volumeSinks={new Map()} peerCommandLists={new Map()} {...handlers} {...props} />,
  );
  return { ...utils, handlers };
}

const pixel = makePeer({ deviceId: 'p1', name: 'Pixel', battery: { isCharging: true, currentCharge: 64 } });
const tv = makePeer({ deviceId: 't1', name: 'Living room', deviceType: 'tv', battery: { isCharging: false, currentCharge: 100 } });
const laptop = makePeer({ deviceId: 'l1', name: 'Laptop', deviceType: 'desktop', connected: false, ipAddress: undefined });

describe('ConnectionsTab', () => {
  it('invites to add a device when none is paired', async () => {
    setup([makePeer({ deviceId: 'x', name: 'Stranger', trusted: false })]);
    expect(screen.getByText('No devices paired yet')).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Paired devices' })).not.toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: '+ Add device' }));
    expect(await screen.findByRole('dialog', { name: 'Add device' })).toBeInTheDocument();
  });

  it('lists paired devices online first, then by name, with their state', () => {
    const remote = makePeer({ deviceId: 'r1', name: 'Away phone', link: 'remote', ipAddress: '100.64.0.2' });
    const discovered = new Map<string, DiscoveredDevice>([['l1', { deviceId: 'l1', deviceName: 'Laptop', ipAddress: '10.0.0.8' }]]);
    setup([laptop, tv, pixel, remote], { discoveredPeers: discovered });
    const items = within(screen.getByRole('list', { name: 'Paired devices' })).getAllByRole('listitem');
    expect(items.map((i) => within(i).getByRole('button', { name: /Open controls/ }).getAttribute('aria-label'))).toEqual([
      'Away phone, Connected remotely. Open controls',
      'Living room, Connected. Open controls',
      'Pixel, Connected, Battery 64%, charging. Open controls',
      'Laptop, Offline. Open controls',
    ]);
    // Connected shows as the tile's dot; the line under the name says Remote, the battery, or the status.
    expect(items[0]).toHaveTextContent('Remote');
    expect(items[0]).not.toHaveTextContent('Connected');
    expect(items[0].querySelector('.conn-peer-badge--remote')).not.toBeNull();
    // A TV has no battery to show, so it says Connected.
    expect(within(items[1]).queryByRole('img', { name: /Battery/ })).not.toBeInTheDocument();
    expect(items[1]).toHaveTextContent('Connected');
    expect(items[2]).not.toHaveTextContent('Connected');
    // Offline is a red dot alone, with no words.
    expect(items[3].querySelector('.conn-peer-badge--offline')).not.toBeNull();
    expect(items[3]).not.toHaveTextContent('Offline');
    expect(within(items[2]).getByRole('img', { name: 'Battery 64%, charging' })).toBeInTheDocument();
    // An offline device without a known address gets the one discovery heard, as its hover title.
    expect(within(items[3]).getByTitle('10.0.0.8')).toBeInTheDocument();
  });

  it('opens the device panel by click or keyboard, and Back closes it', async () => {
    const user = userEvent.setup();
    setup([pixel]);
    await user.click(screen.getByRole('button', { name: 'Pixel, Connected, Battery 64%, charging. Open controls' }));
    expect(await screen.findByRole('dialog', { name: 'Pixel' })).toBeInTheDocument();
    act(() => {
      expect(handleHardwareBack()).toBe(true);
    });
    expect(screen.queryByRole('dialog', { name: 'Pixel' })).not.toBeInTheDocument();

    screen.getByRole('button', { name: 'Pixel, Connected, Battery 64%, charging. Open controls' }).focus();
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('dialog', { name: 'Pixel' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog', { name: 'Pixel' })).not.toBeInTheDocument();
  });

  it('routes the panel actions and media controls to the device', async () => {
    const user = userEvent.setup();
    const playing = makePeer({
      deviceId: 'p1',
      name: 'Pixel',
      mprisState: { player: 'Music', title: 'Tune', isPlaying: false },
      incomingCapabilities: ['link.findmydevice.request', 'link.remoteinput.send'],
    });
    const { handlers } = setup([playing], {
      volumeSinks: new Map([['p1', [{ name: 'media', description: 'Media', volume: 3, muted: false, maxVolume: 10 }]]]),
      peerCommandLists: new Map([['p1', { k: { name: 'Hello', command: 'echo' } }]]),
    });
    await user.click(screen.getByRole('button', { name: 'Pixel, Connected. Open controls' }));
    const media = await screen.findByRole('group', { name: 'Media' });
    await user.click(within(media).getByRole('button', { name: 'Previous' }));
    await user.click(within(media).getByRole('button', { name: 'Play' }));
    await user.click(within(media).getByRole('button', { name: 'Next' }));
    expect(fakeLink.mock('sendMprisAction').mock.calls).toEqual([
      ['p1', 'Music', 'Previous'],
      ['p1', 'Music', 'PlayPause'],
      ['p1', 'Music', 'Next'],
    ]);
    await user.click(screen.getByRole('button', { name: 'Ring' }));
    expect(handlers.onToggleRing).toHaveBeenCalledWith('p1');
    await user.click(screen.getByRole('button', { name: 'Hello' }));
    expect(handlers.onRunCommandTrigger).toHaveBeenCalledWith('p1', 'k');

    // Remote input for a phone opens the keyboard overlay over the panel.
    await user.click(screen.getByRole('button', { name: 'Remote input' }));
    expect(await screen.findByRole('region', { name: 'keyboard for Pixel' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'close keyboard' }));
    expect(screen.queryByRole('region', { name: 'keyboard for Pixel' })).not.toBeInTheDocument();
  });

  it('closes the panel before opening a full-screen tool', async () => {
    const user = userEvent.setup();
    const onShowRemoteControl = vi.fn();
    const onShowCamera = vi.fn();
    setup([makePeer({ deviceId: 'p1', name: 'Pixel', incomingCapabilities: ['link.remotecontrol.signal'] })], { onShowRemoteControl, onShowCamera });
    await user.click(screen.getByRole('button', { name: 'Pixel, Connected. Open controls' }));
    await user.click(await screen.findByRole('button', { name: 'Remote control' }));
    expect(onShowRemoteControl).toHaveBeenCalledWith('p1');
    expect(screen.queryByRole('dialog', { name: 'Pixel' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Pixel, Connected. Open controls' }));
    await user.click(await screen.findByRole('button', { name: 'Camera' }));
    expect(onShowCamera).toHaveBeenCalledWith('p1');
  });

  it('edits a device’s permissions from its row', async () => {
    const user = userEvent.setup();
    const { handlers } = setup([pixel], { devicePermissions: { p1: { clipboard: true, joystick: false } }, localDeviceType: 'desktop' });
    await user.click(screen.getByRole('button', { name: 'Permissions for Pixel' }));
    const dialog = await screen.findByRole('dialog', { name: 'Pixel permissions' });
    expect(within(dialog).getByRole('switch', { name: 'Clipboard sync' })).toBeChecked();
    // Nothing stored means off, as the PC and the phone treat it.
    expect(within(dialog).getByRole('switch', { name: 'Allow remote control and extend screen' })).not.toBeChecked();
    expect(within(dialog).getByRole('switch', { name: 'Allow joystick' })).not.toBeChecked();
    await user.click(within(dialog).getByRole('switch', { name: 'Allow joystick' }));
    expect(handlers.onSetPermission).toHaveBeenCalledWith('p1', 'joystick', true);
    act(() => {
      handleHardwareBack();
    });
    expect(screen.queryByRole('dialog', { name: 'Pixel permissions' })).not.toBeInTheDocument();
  });

  it('renames a device in its row with Enter or Save, and Escape or Cancel keeps the old name', async () => {
    const user = userEvent.setup();
    const onRenameTrustedDevice = vi.fn();
    setup([pixel], { onRenameTrustedDevice });
    await user.click(screen.getByRole('button', { name: 'Rename Pixel' }));
    const input = screen.getByRole('textbox', { name: 'New name for Pixel' });
    expect(input).toHaveValue('Pixel');
    expect(input).toHaveFocus();
    await user.clear(input);
    await user.type(input, '  Work phone {Enter}');
    expect(onRenameTrustedDevice).toHaveBeenCalledWith('p1', 'Work phone');
    expect(screen.queryByRole('textbox', { name: 'New name for Pixel' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Rename Pixel' }));
    await user.type(screen.getByRole('textbox', { name: 'New name for Pixel' }), '!');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(onRenameTrustedDevice).toHaveBeenLastCalledWith('p1', 'Pixel!');

    await user.click(screen.getByRole('button', { name: 'Rename Pixel' }));
    await user.type(screen.getByRole('textbox', { name: 'New name for Pixel' }), 'x{Escape}');
    await user.click(screen.getByRole('button', { name: 'Rename Pixel' }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    // An unchanged name is not sent either.
    await user.click(screen.getByRole('button', { name: 'Rename Pixel' }));
    await user.keyboard('{Enter}');
    expect(onRenameTrustedDevice).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('button', { name: /^Pixel, Connected/ })).toBeInTheDocument();
  });

  it('removes a device only after confirming', async () => {
    const user = userEvent.setup();
    const { handlers } = setup([pixel]);
    await user.click(screen.getByRole('button', { name: 'Remove Pixel' }));
    const confirm = screen.getByRole('dialog', { name: 'Remove device' });
    await user.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    expect(handlers.onUnpair).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Remove Pixel' }));
    await user.click(within(screen.getByRole('dialog', { name: 'Remove device' })).getByRole('button', { name: 'Remove' }));
    expect(handlers.onUnpair).toHaveBeenCalledWith('p1');
  });

  it('exits the pool after confirming, and says why when it fails', async () => {
    const user = userEvent.setup();
    fakeLink.mock('exitPool').mockRejectedValue(new Error('offline'));
    setup([pixel]);
    await user.click(screen.getByRole('button', { name: 'Exit pool' }));
    const confirm = screen.getByRole('dialog', { name: 'Exit pool' });
    await user.click(within(confirm).getByRole('button', { name: 'Exit pool' }));
    await waitFor(() => expect(getToasts().map((t) => t.message)).toContain('Could not exit the pool: offline'));

    const reload = vi.fn();
    const original = window.location;
    Object.defineProperty(window, 'location', { configurable: true, value: { ...original, reload } });
    try {
      fakeLink.mock('exitPool').mockResolvedValue(undefined);
      await user.click(screen.getByRole('button', { name: 'Exit pool' }));
      await user.click(within(screen.getByRole('dialog', { name: 'Exit pool' })).getByRole('button', { name: 'Exit pool' }));
      await waitFor(() => expect(reload).toHaveBeenCalled());
    } finally {
      Object.defineProperty(window, 'location', { configurable: true, value: original });
    }
  });

  it('opens the pairing window with a QR while Add device is shown, and closes it after', async () => {
    const user = userEvent.setup();
    setup([pixel]);
    const toggle = screen.getByRole('button', { name: '+ Add device' });
    expect(toggle).toHaveAttribute('aria-haspopup', 'dialog');
    await user.click(toggle);
    expect(screen.getByRole('dialog', { name: 'Add device' })).toBeInTheDocument();
    expect(await screen.findByRole('img', { name: 'Device QR Code' })).toHaveAttribute('src', 'data:image/png;base64,PAIR');
    expect(fakeLink.mock('openPairingWindow')).toHaveBeenCalled();
    expect(qr.pairing).toHaveBeenCalledWith('192.168.1.10', expect.any(Number), 'fp', 'tok');

    await user.click(screen.getByRole('button', { name: 'Close add device' }));
    expect(screen.queryByRole('dialog', { name: 'Add device' })).not.toBeInTheDocument();
    expect(fakeLink.mock('closePairingWindow')).toHaveBeenCalled();
  });

  it('renews the pairing token while the QR is up', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      setup([pixel], { showAddDevice: true, onSetShowAddDevice: () => {} });
      await screen.findByRole('img', { name: 'Device QR Code' });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });
      expect(fakeLink.mock('refreshPairingToken')).toHaveBeenCalled();
      await waitFor(() => expect(qr.pairing).toHaveBeenLastCalledWith('192.168.1.10', expect.any(Number), 'fp', 'tok2'));
    } finally {
      vi.useRealTimers();
    }
  });

  it('redraws the QR with a new token as soon as a device used the old one', async () => {
    setup([pixel], { showAddDevice: true, onSetShowAddDevice: () => {} });
    await screen.findByRole('img', { name: 'Device QR Code' });
    await waitFor(() => expect(fakeLink.listenerCount('onPairingTokenRenewed')).toBe(1));
    act(() => fakeLink.emit('onPairingTokenRenewed', 'fresh'));
    await waitFor(() => expect(qr.pairing).toHaveBeenLastCalledWith('192.168.1.10', expect.any(Number), 'fp', 'fresh'));
  });

  it('falls back to a plain address QR without a pairing window', async () => {
    fakeLink.remove('openPairingWindow');
    fakeLink.mock('getIdentity').mockResolvedValue({ deviceId: 'me', deviceName: 'Me', ipAddress: '10.1.1.1' });
    setup([], { showAddDevice: true, onSetShowAddDevice: () => {} });
    expect(await screen.findByRole('img', { name: 'Device QR Code' })).toHaveAttribute('src', 'data:image/png;base64,LINK');
    expect(qr.link).toHaveBeenCalledWith('10.1.1.1', expect.any(Number));
  });

  it('connects by typed address, with the button or Enter', async () => {
    const user = userEvent.setup();
    const onSetShowAddDevice = vi.fn();
    const { handlers } = setup([], { showAddDevice: true, onSetShowAddDevice });
    const connect = screen.getByRole('button', { name: 'Connect' });
    expect(connect).toBeDisabled();
    const field = screen.getByPlaceholderText('IP address of the other device');
    await user.type(field, '  10.0.0.9 ');
    await user.click(connect);
    expect(handlers.onConnect).toHaveBeenCalledWith('10.0.0.9');
    expect(onSetShowAddDevice).toHaveBeenCalledWith(false);
    await user.type(field, '{Enter}');
    expect(handlers.onConnect).toHaveBeenCalledTimes(2);
  });

  it('switches visibility', async () => {
    const { handlers } = setup([], { showAddDevice: true, onSetShowAddDevice: () => {}, visibilityEnabled: false });
    const visibility = screen.getByRole('switch', { name: 'Device visibility' });
    expect(visibility).not.toBeChecked();
    expect(visibility).toHaveAccessibleDescription(/Paired devices only/);
    await userEvent.setup().click(visibility);
    expect(handlers.onVisibilityToggle).toHaveBeenCalledWith(true);
  });

  it('lists strangers nearby for pairing, but not paired devices', async () => {
    const onSetShowAddDevice = vi.fn();
    const discovered = new Map<string, DiscoveredDevice>([
      ['n1', { deviceId: 'n1', deviceName: 'New phone', deviceType: 'phone', ipAddress: '10.0.0.30' }],
      ['n2', { deviceId: 'n2abcdef99', deviceName: '', deviceType: 'tv' }],
      ['n3', { deviceId: 'n3', deviceName: 'Some PC', deviceType: 'desktop' }],
      ['p1', { deviceId: 'p1', deviceName: 'Pixel' }],
      ['h1', { deviceId: 'h1', deviceName: 'Hidden', trusted: true }],
    ]);
    const { handlers } = setup([pixel], { showAddDevice: true, onSetShowAddDevice, discoveredPeers: discovered });
    expect(screen.getByText('Phone • 10.0.0.30')).toBeInTheDocument();
    expect(screen.getByText('TV')).toBeInTheDocument();
    expect(screen.getByText('PC')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Pair with Pixel' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Pair with Hidden' })).not.toBeInTheDocument();
    // A device without a name is shown by the start of its id.
    expect(screen.getByRole('button', { name: 'Pair with n2' })).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Pair with New phone' }));
    expect(handlers.onPair).toHaveBeenCalledWith('n1');
    expect(onSetShowAddDevice).toHaveBeenCalledWith(false);
  });

  it('says it is still looking when nobody is nearby, and opens the scanner', async () => {
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: () => new Promise(() => {}), enumerateDevices: () => Promise.resolve([]) },
    });
    const user = userEvent.setup();
    setup([], { showAddDevice: true, onSetShowAddDevice: () => {} });
    expect(screen.getByText(/Looking for devices on this network/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Scan QR code' }));
    expect(screen.getByRole('dialog', { name: 'Scan connection code' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Close scanner' }));
    expect(screen.queryByRole('dialog', { name: 'Scan connection code' })).not.toBeInTheDocument();
  });

  it('closes Add device with Back', async () => {
    setup([]);
    // With nothing paired there is still one Add device button: the one below the list.
    expect(screen.getAllByRole('button', { name: /Add device/ })).toHaveLength(1);
    await userEvent.setup().click(screen.getByRole('button', { name: '+ Add device' }));
    expect(screen.getByRole('dialog', { name: 'Add device' })).toBeInTheDocument();
    act(() => {
      handleHardwareBack();
    });
    expect(screen.queryByRole('dialog', { name: 'Add device' })).not.toBeInTheDocument();
  });

  it('says so when a media command fails, rather than leaving the rejection unhandled', async () => {
    const user = userEvent.setup();
    fakeLink.mock('sendMprisAction').mockRejectedValue(new Error('gone'));
    setup([makePeer({ deviceId: 'p1', name: 'Pixel', mprisState: { player: 'Music', title: 'Tune', isPlaying: true } })]);
    await user.click(screen.getByRole('button', { name: 'Pixel, Connected. Open controls' }));
    const media = await screen.findByRole('group', { name: 'Media' });
    await user.click(within(media).getByRole('button', { name: 'Next' }));
    await waitFor(() => expect(getToasts().map((t) => t.message)).toContain('Could not control playback: gone'));
  });

  it('shows that the code is being drawn, and still closes the window if closing fails', async () => {
    let drawn: (url: string) => void = () => {};
    qr.pairing.mockImplementationOnce(() => new Promise<string>((resolve) => { drawn = resolve; }));
    fakeLink.mock('closePairingWindow').mockRejectedValue(new Error('already closed'));
    const user = userEvent.setup();
    setup([pixel]);
    await user.click(screen.getByRole('button', { name: '+ Add device' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Generating QR code…');
    await act(async () => drawn('data:image/png;base64,LATE'));
    expect(screen.getByRole('img', { name: 'Device QR Code' })).toHaveAttribute('src', 'data:image/png;base64,LATE');
    expect(screen.getByText('Scan from your other device to connect instantly')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Close add device' }));
    expect(fakeLink.mock('closePairingWindow')).toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: 'Add device' })).not.toBeInTheDocument();
  });
});

// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import DeviceControlPanel from './DeviceControlPanel';
import { fakeLink } from '../test/fakeLink';
import { makePeer } from '../test/peers';
import { panelHandlers } from './deviceControl/panelTestProps';
import { getToasts } from '../utils/toast';
import type { PeerDevice, VolumeSink } from '../types/peer';

const ALL_CAPS = [
  'link.findmydevice.request',
  'link.location.request',
  'link.lock',
  'link.flashlight',
  'link.dnd',
  'link.remotecontrol.signal',
  'link.remoteinput.send',
];

type Props = React.ComponentProps<typeof DeviceControlPanel>;

function setup(device: Partial<PeerDevice> = {}, props: Partial<Props> = {}) {
  const handlers = panelHandlers();
  const peer = makePeer({ deviceId: 'phone-1', name: 'Pixel', incomingCapabilities: ALL_CAPS, ...device });
  const utils = render(
    <DeviceControlPanel
      deviceId={peer.deviceId}
      device={peer}
      selectedSinks={[]}
      isMediaActive={false}
      mprisState={null}
      peerCommands={{}}
      {...handlers}
      {...props}
    />,
  );
  return { ...utils, handlers, peer };
}

const group = (name: string) => screen.getByRole('group', { name });

describe('DeviceControlPanel on a PC', () => {
  it('is a dialog named after the device, with quick actions and tools for a phone', async () => {
    const { handlers } = setup({ battery: { isCharging: false, currentCharge: 80 }, dnd: { enabled: false, granted: true } });
    const dialog = screen.getByRole('dialog', { name: 'Pixel' });
    expect(within(dialog).getByRole('img', { name: 'Connected' })).toBeInTheDocument();
    expect(within(dialog).getByRole('img', { name: 'Battery 80%' })).toBeInTheDocument();

    const quick = group('Quick');
    expect(within(quick).getAllByRole('button').map((b) => b.textContent)).toEqual([
      'Do not disturb', 'Flashlight', 'Locate', 'Lock', 'Ring', 'Speed test',
    ]);
    const tools = group('Tools');
    // A PC views a phone's camera and screen and sends it remote input; presenter and joystick are phone-side tools.
    expect(within(tools).getAllByRole('button').map((b) => b.textContent)).toEqual(['Camera', 'Remote control', 'Remote input']);

    const user = userEvent.setup();
    await user.click(within(quick).getByRole('button', { name: 'Ring' }));
    await user.click(within(quick).getByRole('button', { name: 'Lock' }));
    await user.click(within(quick).getByRole('button', { name: 'Flashlight' }));
    await user.click(within(quick).getByRole('button', { name: 'Do not disturb' }));
    await user.click(within(quick).getByRole('button', { name: 'Speed test' }));
    await user.click(within(tools).getByRole('button', { name: 'Camera' }));
    await user.click(within(tools).getByRole('button', { name: 'Remote control' }));
    await user.click(within(tools).getByRole('button', { name: 'Remote input' }));
    expect(handlers.onToggleRing).toHaveBeenCalledWith('phone-1');
    expect(handlers.onLock).toHaveBeenCalledWith('phone-1');
    expect(handlers.onToggleFlashlight).toHaveBeenCalledWith('phone-1');
    expect(handlers.onToggleDnd).toHaveBeenCalledWith('phone-1');
    expect(handlers.onSpeedTest).toHaveBeenCalledWith('phone-1');
    expect(handlers.onShowCamera).toHaveBeenCalledWith('phone-1');
    expect(handlers.onShowRemoteControl).toHaveBeenCalledWith('phone-1');
    expect(handlers.onShowRemoteInput).toHaveBeenCalledWith('phone-1');
  });

  it('shows toggles as pressed and disables what cannot run now', () => {
    setup(
      { isRinging: true, isLocked: true, flashlight: true, dnd: { enabled: true, granted: false } },
      { activeSpeedTestDeviceId: 'phone-1' },
    );
    expect(screen.getByRole('button', { name: 'Stop' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Unlock' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Flashlight' })).toHaveAttribute('aria-pressed', 'true');
    // DND without the phone's DND access, and a speed test already running, cannot be pressed.
    expect(screen.getByRole('button', { name: 'Do not disturb' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Speed test' })).toBeDisabled();
    // Only the running speed test pulses; DND is unavailable, not in progress (an offline phone pulsed for ever).
    expect(screen.getByRole('button', { name: 'Speed test' })).toHaveClass('testing-pulse');
    expect(screen.getByRole('button', { name: 'Do not disturb' })).not.toHaveClass('testing-pulse');
    expect(screen.getByText('Testing the connection speed to Pixel…')).toBeInTheDocument();
  });

  it('hides what the device does not allow or does not accept', () => {
    setup({ allowedCapabilities: ['flashlight'], incomingCapabilities: ['link.lock', 'link.flashlight'] });
    const quick = group('Quick');
    expect(within(quick).getAllByRole('button').map((b) => b.textContent)).toEqual(['Flashlight', 'Lock', 'Speed test']);
    expect(screen.queryByRole('group', { name: 'Tools' })).not.toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Media' })).not.toBeInTheDocument();
    expect(screen.queryByRole('switch', { name: 'Virtual drive' })).not.toBeInTheDocument();
  });

  it('says which features the device has turned off for this one, and where to turn them on', () => {
    setup({ deviceType: 'phone', allowedCapabilities: ['flashlight'], incomingCapabilities: ['link.flashlight', 'link.location.request'] });
    expect(screen.getByText(/Turned off on Pixel: Locate. To use them, open Link on Pixel/)).toBeInTheDocument();
  });

  it('says nothing about turned-off features while the device has not sent its list', () => {
    setup();
    expect(screen.queryByText(/Turned off on/)).not.toBeInTheDocument();
  });

  it('runs custom commands, listed by name', async () => {
    const { handlers } = setup({}, { peerCommands: { b: { name: 'Sleep', command: 'x' }, a: { name: 'Backup', command: 'y' } } });
    const commands = group('Commands');
    expect(within(commands).getAllByRole('button').map((b) => b.textContent)).toEqual(['Backup', 'Sleep']);
    await userEvent.setup().click(within(commands).getByRole('button', { name: 'Sleep' }));
    expect(handlers.onRunCommandTrigger).toHaveBeenCalledWith('phone-1', 'b');
  });

  it('sets volume per stream and mutes all but the alarm and brightness', async () => {
    const sinks: VolumeSink[] = [
      { name: 'media', description: 'Media', volume: 5, muted: false, maxVolume: 10 },
      { name: 'alarm', description: 'Alarm', volume: 50, muted: false },
      { name: 'brightness', description: 'Brightness', volume: 30, muted: false },
      { name: 'ring', description: 'Ring', volume: 0, muted: true },
    ];
    const { handlers } = setup({}, { selectedSinks: sinks });
    const media = screen.getByRole('slider', { name: 'Media' });
    expect(media).toHaveAttribute('aria-valuetext', '50%');
    fireEvent.change(media, { target: { value: '7' } });
    expect(handlers.onSetVolume).toHaveBeenCalledWith('phone-1', 'media', 7);
    expect(screen.queryByRole('button', { name: 'Mute Alarm' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Mute Brightness' })).not.toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Mute Ring' }));
    expect(handlers.onToggleMute).toHaveBeenCalledWith('phone-1', 'ring');
  });

  it('shows what is playing and controls it', async () => {
    const { handlers } = setup({}, { mprisState: { title: 'Song?id=4', artist: 'Band', player: 'Music', isPlaying: true }, isMediaActive: true });
    const media = group('Media');
    expect(media).toHaveTextContent('Song');
    expect(media).not.toHaveTextContent('id=4');
    expect(media).toHaveTextContent('Band');
    const user = userEvent.setup();
    await user.click(within(media).getByRole('button', { name: 'Previous' }));
    await user.click(within(media).getByRole('button', { name: 'Pause' }));
    await user.click(within(media).getByRole('button', { name: 'Next' }));
    expect(handlers.onMprisPrev).toHaveBeenCalled();
    expect(handlers.onMprisPlay).toHaveBeenCalled();
    expect(handlers.onMprisNext).toHaveBeenCalled();
  });

  it('names an unknown track and offers Play when paused', () => {
    setup();
    const media = group('Media');
    expect(media).toHaveTextContent('Unknown track');
    expect(media).toHaveTextContent('Unknown artist');
    expect(within(media).getByRole('button', { name: 'Play' })).toBeInTheDocument();
  });

  it('mounts and unmounts the phone as a drive, and reports a failure', async () => {
    const user = userEvent.setup();
    const { unmount } = setup();
    const drive = screen.getByRole('switch', { name: 'Virtual drive' });
    expect(drive).not.toBeChecked();
    expect(screen.getByText('Not mounted')).toBeInTheDocument();
    await user.click(drive);
    expect(fakeLink.mock('fsMountDevice')).toHaveBeenCalledWith('phone-1');
    unmount();

    setup({ driveLetter: 'L' });
    expect(screen.getByText('Mounted on L')).toBeInTheDocument();
    fakeLink.mock('fsUnmountDevice').mockRejectedValue(new Error('busy'));
    await user.click(screen.getByRole('switch', { name: 'Virtual drive' }));
    await waitFor(() => expect(getToasts().map((t) => t.message)).toContain('Could not unmount the drive: busy'));
  });

  it('picks a drive letter from the free ones', async () => {
    fakeLink.mock('getDeviceMountConfig').mockResolvedValue({ letters: ['L', 'M', 'N'], occupiedLetters: ['M'], preferredDriveLetter: '' });
    const user = userEvent.setup();
    setup();
    const picker = await screen.findByRole('button', { name: 'Drive letter: Automatic' });
    await user.click(picker);
    const list = screen.getByRole('listbox', { name: 'Drive letters' });
    expect(within(list).getAllByRole('option').map((o) => o.textContent)).toEqual(['Automatic', 'L', 'N']);
    expect(within(list).getByRole('option', { name: 'Automatic' })).toHaveAttribute('aria-selected', 'true');

    fakeLink.mock('getDeviceMountConfig').mockResolvedValue({ letters: ['L', 'M', 'N'], occupiedLetters: ['M'], preferredDriveLetter: 'N' });
    await user.click(within(list).getByRole('option', { name: 'N' }));
    expect(fakeLink.mock('setDeviceMountLetter')).toHaveBeenCalledWith('phone-1', 'N');
    expect(await screen.findByRole('button', { name: 'Drive letter: N' })).toBeInTheDocument();
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();

    // Escape closes only the list, not the panel.
    await user.click(screen.getByRole('button', { name: 'Drive letter: N' }));
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' });
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();

    fakeLink.mock('setDeviceMountLetter').mockRejectedValue(new Error('in use'));
    await user.click(screen.getByRole('button', { name: 'Drive letter: N' }));
    await user.click(screen.getByRole('option', { name: 'Automatic' }));
    await waitFor(() => expect(getToasts().map((t) => t.message)).toContain('Could not change the drive letter: in use'));
    // The picker goes back to the letter still in use.
    expect(screen.getByRole('button', { name: 'Drive letter: N' })).toBeInTheDocument();
  });

  it('closes the drive letter list on a click outside it, leaving the panel open', async () => {
    const user = userEvent.setup();
    const { container, handlers } = setup();
    await user.click(await screen.findByRole('button', { name: 'Drive letter: Automatic' }));
    expect(screen.getByRole('button', { name: 'Drive letter: Automatic' })).toHaveAttribute('aria-expanded', 'true');
    await user.click(container.querySelector('.dc-letter-backdrop') as HTMLElement);
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(handlers.onClose).not.toHaveBeenCalled();
  });

  it('waits for a mount to finish before the switch can be flipped again', async () => {
    let finish: (ok: boolean) => void = () => {};
    fakeLink.mock('fsMountDevice').mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    setup();
    const drive = screen.getByRole('switch', { name: 'Virtual drive' });
    await userEvent.setup().click(drive);
    expect(drive).toBeDisabled();
    finish(true);
    await waitFor(() => expect(drive).toBeEnabled());
  });

  it('renames the device with Enter or Save, and Escape cancels only the rename', async () => {
    const user = userEvent.setup();
    const { handlers } = setup();
    await user.click(screen.getByRole('button', { name: 'Rename device' }));
    const input = screen.getByRole('textbox', { name: 'New device name' });
    expect(input).toHaveValue('Pixel');
    await user.clear(input);
    await user.type(input, 'Work phone{Enter}');
    expect(handlers.onRenameTrustedDevice).toHaveBeenCalledWith('phone-1', 'Work phone');

    await user.click(screen.getByRole('heading', { name: 'Pixel' }));
    await user.type(screen.getByRole('textbox', { name: 'New device name' }), '!');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(handlers.onRenameTrustedDevice).toHaveBeenLastCalledWith('phone-1', 'Pixel!');

    await user.click(screen.getByRole('button', { name: 'Rename device' }));
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'New device name' }), { key: 'Escape' });
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(handlers.onClose).not.toHaveBeenCalled();
  });

  it('closes from the close button, Escape and the backdrop', async () => {
    const user = userEvent.setup();
    const { handlers, container } = setup();
    await user.click(screen.getByRole('button', { name: 'Close' }));
    await user.keyboard('{Escape}');
    await user.click(container.querySelector('.modal') as HTMLElement);
    expect(handlers.onClose).toHaveBeenCalledTimes(3);
  });

  it('opens Locate for the device', async () => {
    setup();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Locate' }));
    expect(await screen.findByRole('dialog', { name: 'Locate Pixel' })).toBeInTheDocument();
  });

  it('while offline, says so and disables every control', () => {
    setup({ connected: false });
    expect(screen.getByRole('status')).toHaveTextContent('Pixel is offline. These controls work again when it reconnects.');
    expect(screen.getByRole('img', { name: 'Offline' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Ring' })).toBeDisabled();
  });

  it('offers only pairing for an unpaired device', async () => {
    const { handlers } = setup({ trusted: false });
    expect(screen.getByText(/This device is not paired/)).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Quick' })).not.toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Pair device' }));
    expect(handlers.onPair).toHaveBeenCalledWith('phone-1');
    expect(handlers.onClose).toHaveBeenCalled();
  });

  it('a TV target has no battery, locate or camera', () => {
    setup({ deviceType: 'tv', battery: { isCharging: false, currentCharge: 50 } });
    expect(screen.queryByRole('img', { name: /Battery/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Locate' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Camera' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remote control' })).toBeInTheDocument();
  });

  it('lists a desktop target without phone-only tools, even before its handshake', () => {
    setup({ deviceType: 'desktop', connected: false, incomingCapabilities: [] });
    expect(screen.getByRole('button', { name: 'Remote control' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remote input' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Camera' })).not.toBeInTheDocument();
  });
});

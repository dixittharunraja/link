// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { fakeLink } from '../test/fakeLink';
import AudioSinkTab from './AudioSinkTab';
import { toast } from '../utils/toast';
import type { PeerDevice } from '../types/peer';

vi.mock('qrcode', () => ({ default: { toDataURL: () => Promise.resolve('data:image/png;base64,QR') } }));
// The camera scanner is covered by its own tests; here a decoded code is all that matters.
vi.mock('./ModalDialog', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./ModalDialog')>()),
  ScannerModal: ({ open, onDecoded }: { open: boolean; onDecoded: (text: string) => void }) =>
    open ? <button type="button" onClick={() => onDecoded('link:10.0.0.90:7003')}>Decoded</button> : null,
}));

const identity = { deviceId: 'me', deviceName: 'Desk', ipAddress: '192.168.1.40', ipAddresses: ['192.168.1.40'] };
const peers = new Map<string, PeerDevice>([
  ['p1', { deviceId: 'p1', name: 'Pixel', deviceType: 'phone', trusted: true }],
  ['p2', { deviceId: 'p2', name: 'Laptop', deviceType: 'laptop', trusted: true }],
  ['p3', { deviceId: 'p3', name: 'Tab', deviceType: 'tablet', trusted: true }],
  ['p4', { deviceId: 'p4', name: 'Telly', deviceType: 'tv', trusted: true }],
]);

function renderTab(isMobile = false) {
  return render(<AudioSinkTab peers={peers} localIdentity={identity} isMobile={isMobile} />);
}

describe('AudioSinkTab hosting', () => {
  it('starts a session on the chosen output device and shows the QR code', async () => {
    const user = userEvent.setup();
    fakeLink.mock('getAudioSinkDevices').mockResolvedValue([
      { id: 'spk', name: 'Speakers', isDefault: true },
      { id: 'hp', name: 'Headphones', isDefault: false },
    ]);
    renderTab();
    expect(screen.getByText('Join a Session')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Start Session' }));
    expect(fakeLink.mock('startAudioSink')).toHaveBeenCalledWith(undefined);
    expect(await screen.findByRole('img', { name: 'Audio session QR code' })).toBeInTheDocument();
    expect(screen.getByText('Active listeners (0)')).toBeInTheDocument();
    expect(screen.queryByText('Join a Session')).not.toBeInTheDocument();

    // The output picker is a listbox: choose Headphones, then back to the default.
    const picker = screen.getByRole('button', { name: /Capture output device/ });
    expect(picker).toHaveTextContent('Default playback device');
    await user.click(picker);
    expect(picker).toHaveAttribute('aria-expanded', 'true');
    const list = screen.getByRole('listbox');
    expect(within(list).getByRole('option', { name: 'Speakers (Default)' })).toBeInTheDocument();
    await user.click(within(list).getByRole('option', { name: 'Headphones' }));
    expect(fakeLink.mock('switchAudioSinkDevice')).toHaveBeenCalledWith('hp');
    expect(picker).toHaveTextContent('Headphones');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();

    await user.click(picker);
    expect(screen.getByRole('option', { name: 'Headphones' })).toHaveAttribute('aria-selected', 'true');
    await user.click(screen.getByRole('option', { name: 'Default playback device' }));
    expect(fakeLink.mock('switchAudioSinkDevice')).toHaveBeenLastCalledWith(undefined);
  });

  it('returns to the start page when the PC stops hosting, but not when a listened-to host ends', async () => {
    fakeLink.mock('getAudioSinkStatus').mockResolvedValue({ hosting: true, listeners: [{ id: 'c1', label: 'Pixel' }] });
    renderTab();
    expect(await screen.findByText('Active listeners (1)')).toBeInTheDocument();
    // audio-sink-ended is about a host this PC listens to; hosting stays as it is.
    act(() => fakeLink.emit('onAudioSinkEnded', 'host ended'));
    expect(screen.getByText('Active listeners (1)')).toBeInTheDocument();
    act(() => fakeLink.emit('onAudioSinkStopped'));
    expect(screen.queryByText(/Active listeners/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start Session' })).toBeInTheDocument();
  });

  it('closes the output list with Escape before anything else', async () => {
    const user = userEvent.setup();
    fakeLink.mock('getAudioSinkStatus').mockResolvedValue({ hosting: true, listeners: [] });
    renderTab();
    const picker = await screen.findByRole('button', { name: /Capture output device/ });
    await user.click(picker);
    expect(screen.getByRole('listbox')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('shows why a session could not start', async () => {
    const user = userEvent.setup();
    fakeLink.mock('startAudioSink').mockResolvedValueOnce({ started: false, error: 'no loopback' });
    renderTab();
    await user.click(screen.getByRole('button', { name: 'Start Session' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not start the session: no loopback');

    fakeLink.mock('startAudioSink').mockRejectedValueOnce(new Error('denied'));
    await user.click(screen.getByRole('button', { name: 'Start Session' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Could not start the session: denied'));
  });

  it('restores a hosted session with its listeners and manages them', async () => {
    const user = userEvent.setup();
    fakeLink.mock('getAudioSinkStatus').mockResolvedValue({ hosting: true, listeners: [{ id: 'l1', label: 'Pixel' }] });
    renderTab();
    expect(await screen.findByText('Active listeners (1)')).toBeInTheDocument();

    act(() => {
      fakeLink.emit('onAudioSinkListenerJoined', 'l2', 'Laptop');
      fakeLink.emit('onAudioSinkListenerJoined', 'l3', 'Tab');
      fakeLink.emit('onAudioSinkListenerJoined', 'l4', 'Telly');
    });
    expect(screen.getByText('Active listeners (4)')).toBeInTheDocument();
    act(() => fakeLink.emit('onAudioSinkListenerLeft', 'l4'));
    expect(screen.getByText('Active listeners (3)')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Disconnect Laptop' }));
    expect(fakeLink.mock('kickAudioSinkListener')).toHaveBeenCalledWith('l2');
    await user.click(screen.getByRole('button', { name: 'Block Pixel' }));
    expect(fakeLink.mock('blockAudioSinkListener')).toHaveBeenCalledWith('l1');

    await user.click(screen.getByRole('button', { name: 'Mute' }));
    expect(fakeLink.mock('setAudioSinkMuted')).toHaveBeenCalledWith(true);
    await user.click(screen.getByRole('button', { name: 'Unmute' }));
    expect(fakeLink.mock('setAudioSinkMuted')).toHaveBeenLastCalledWith(false);

    // A host-side error lands in the host panel.
    act(() => fakeLink.emit('onAudioSinkError', 'encoder crashed'));
    expect(screen.getByRole('alert')).toHaveTextContent('encoder crashed');

    await user.click(screen.getByRole('button', { name: 'End Session' }));
    expect(fakeLink.mock('endAudioSink')).toHaveBeenCalled();
    expect(await screen.findByRole('button', { name: 'Start Session' })).toBeInTheDocument();
  });

  it('still ends the session locally when stopping fails, and says so', async () => {
    const user = userEvent.setup();
    const toastError = vi.spyOn(toast, 'error');
    fakeLink.mock('getAudioSinkStatus').mockResolvedValue({ hosting: true });
    fakeLink.mock('endAudioSink').mockRejectedValue(new Error('gone'));
    renderTab();
    await user.click(await screen.findByRole('button', { name: 'End Session' }));
    expect(toastError).toHaveBeenCalledWith('Could not stop the session: gone');
    expect(await screen.findByRole('button', { name: 'Start Session' })).toBeInTheDocument();
  });

  it('asks before a guest may listen', async () => {
    const user = userEvent.setup();
    fakeLink.mock('getAudioSinkStatus').mockResolvedValue({ hosting: true });
    renderTab();
    await screen.findByText('Active listeners (0)');
    act(() => {
      fakeLink.emit('onAudioSinkGuestPinPending', 'g1', '1357', '10.0.0.9', 'Friend');
      fakeLink.emit('onAudioSinkGuestPinPending', 'g2', '2468', '10.0.0.10');
      fakeLink.emit('onAudioSinkGuestPinPending', 'g3', '3579', '10.0.0.11', 'Third');
    });
    expect(screen.getByText(/Friend wants to listen to your audio/)).toBeInTheDocument();
    await user.click(screen.getAllByRole('button', { name: 'Accept' })[0]);
    expect(fakeLink.mock('acceptAudioSinkGuest')).toHaveBeenCalledWith('g1');
    await user.click(screen.getAllByRole('button', { name: 'Reject' })[0]);
    expect(fakeLink.mock('rejectAudioSinkGuest')).toHaveBeenCalledWith('g2');
    await user.click(screen.getByRole('button', { name: 'Block' }));
    expect(fakeLink.mock('blockAudioSinkGuest')).toHaveBeenCalledWith('g3');
  });

  it('shows the Android capture hint and no output picker on a phone', async () => {
    const user = userEvent.setup();
    renderTab(true);
    expect(screen.getByText(/Android will ask you to confirm/)).toBeInTheDocument();
    expect(fakeLink.mock('getAudioSinkDevices')).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Start Session' }));
    await screen.findByText('Active listeners (0)');
    expect(screen.queryByRole('button', { name: /Capture output device/ })).not.toBeInTheDocument();
  });
});

describe('AudioSinkTab listening', () => {
  it('joins by address with a PIN, plays, shows the delay and leaves', async () => {
    const user = userEvent.setup();
    renderTab();
    const connect = screen.getByRole('button', { name: 'Connect' });
    expect(connect).toBeDisabled();
    await user.type(screen.getByPlaceholderText("Host's IP address"), '10.0.0.5, 10.0.0.6');
    await user.click(connect);
    expect(fakeLink.mock('joinAudioSinkGuest')).toHaveBeenCalledWith('10.0.0.5, 10.0.0.6');
    expect(screen.getByText('Connecting to 10.0.0.5, 10.0.0.6...')).toBeInTheDocument();

    act(() => fakeLink.emit('onAudioSinkPinComputed', '4444'));
    expect(screen.getByText('4444')).toBeInTheDocument();

    act(() => fakeLink.emit('onAudioSinkAdmitted', 'Living Room PC'));
    expect(screen.getByRole('status')).toHaveTextContent('Receiving audio from Living Room PC');

    act(() => fakeLink.emit('onAudioSinkLatency', 42));
    expect(screen.getByText('Delay 42 ms')).toBeInTheDocument();

    const volume = screen.getByRole('slider', { name: 'Volume' });
    fireEvent.change(volume, { target: { value: '1.5' } });
    expect(fakeLink.mock('setAudioSinkListenerVolume')).toHaveBeenLastCalledWith(1.5);
    expect(volume).toHaveAttribute('aria-valuetext', '150%');

    await user.click(screen.getByRole('button', { name: 'Disconnect' }));
    expect(fakeLink.mock('leaveAudioSink')).toHaveBeenCalled();
    expect(await screen.findByText('Join a Session')).toBeInTheDocument();
  });

  it('joins a paired host with its token, from the list or by its address', async () => {
    const user = userEvent.setup();
    renderTab();
    act(() => fakeLink.emit('onAudioSinkPairedSessionStarted', 'p1', 'tok-1', '10.0.0.21'));
    expect(screen.getByText('Pixel has an audio session')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Join' }));
    expect(fakeLink.mock('joinAudioSinkPaired')).toHaveBeenCalledWith('p1', 'tok-1', 'Pixel');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    // Typing a paired host's address uses its token instead of the PIN flow.
    act(() => fakeLink.emit('onAudioSinkPairedSessionStarted', 'p2', 'tok-2', '10.0.0.22'));
    await user.type(screen.getByPlaceholderText("Host's IP address"), '10.0.0.99,10.0.0.22{Enter}');
    expect(fakeLink.mock('joinAudioSinkPaired')).toHaveBeenLastCalledWith('p2', 'tok-2', 'Laptop');
    expect(fakeLink.mock('joinAudioSinkGuest')).not.toHaveBeenCalled();
  });

  it('drops a paired session when it ends or its device disconnects', () => {
    renderTab();
    act(() => {
      fakeLink.emit('onAudioSinkPairedSessionStarted', 'p1', 't', '10.0.0.21');
      fakeLink.emit('onAudioSinkPairedSessionStarted', 'unknown-device-id', 't', '10.0.0.23');
    });
    expect(screen.getByText('unknown- has an audio session')).toBeInTheDocument();
    act(() => fakeLink.emit('onAudioSinkPairedSessionEnded', 'p1'));
    expect(screen.queryByText('Pixel has an audio session')).not.toBeInTheDocument();
    act(() => fakeLink.emit('onDeviceDisconnected', 'unknown-device-id'));
    expect(screen.queryByText(/has an audio session/)).not.toBeInTheDocument();
  });

  it('shows listener errors, rejections and removals inline', async () => {
    const user = userEvent.setup();
    renderTab();
    await user.type(screen.getByPlaceholderText("Host's IP address"), '10.0.0.5');
    await user.click(screen.getByRole('button', { name: 'Connect' }));
    act(() => fakeLink.emit('onAudioSinkClosed', 'rejected by host'));
    expect(screen.getByRole('alert')).toHaveTextContent('Rejected by host');

    act(() => fakeLink.emit('onAudioSinkError', 'unreachable'));
    expect(screen.getByRole('alert')).toHaveTextContent('unreachable');

    await user.click(screen.getByRole('button', { name: 'Connect' }));
    act(() => fakeLink.emit('onAudioSinkAdmitted', ''));
    act(() => fakeLink.emit('onAudioSinkEnded'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Connect' }));
    act(() => fakeLink.emit('onAudioSinkAdmitted', 'Host'));
    // A clean close is not an error.
    act(() => fakeLink.emit('onAudioSinkClosed', '1000'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('restores a session it was already listening to', async () => {
    const toastError = vi.spyOn(toast, 'error');
    fakeLink.mock('getAudioSinkStatus').mockResolvedValue({ listening: true, hostLabel: 'Studio' });
    fakeLink.mock('leaveAudioSink').mockRejectedValue('socket closed');
    const user = userEvent.setup();
    renderTab(true);
    expect(await screen.findByText('Receiving audio from Studio')).toBeInTheDocument();
    // The phone plays at the system volume; no slider.
    expect(screen.queryByRole('slider')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Disconnect' }));
    expect(toastError).toHaveBeenCalledWith('Could not stop the session: socket closed');
  });

  it('unsubscribes everything when closed', () => {
    const { unmount } = renderTab();
    expect(fakeLink.listenerCount('onAudioSinkAdmitted')).toBe(1);
    unmount();
    expect(fakeLink.listenerCount('onAudioSinkAdmitted')).toBe(0);
    expect(fakeLink.listenerCount('onDeviceDisconnected')).toBe(0);
  });
});

describe('AudioSinkTab when a request fails', () => {
  it('ends the connecting card with the reason when a join cannot be sent', async () => {
    const user = userEvent.setup();
    fakeLink.mock('joinAudioSinkGuest').mockRejectedValueOnce(new Error('no route'));
    renderTab();
    await user.type(screen.getByPlaceholderText("Host's IP address"), '10.0.0.5{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not join the session: no route');
    expect(screen.getByRole('button', { name: 'Connect' })).toBeInTheDocument();
  });

  it('keeps a paired session joinable when joining it fails', async () => {
    const user = userEvent.setup();
    fakeLink.mock('joinAudioSinkPaired').mockRejectedValueOnce(new Error('token expired'));
    renderTab();
    act(() => fakeLink.emit('onAudioSinkPairedSessionStarted', 'p1', 'tok-1', '10.0.0.21'));
    await user.click(screen.getByRole('button', { name: 'Join' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('token expired');
    expect(screen.getByText('Pixel has an audio session')).toBeInTheDocument();
  });

  it('puts the mute back and says so when the host cannot apply it, and reports failed kicks and device switches', async () => {
    const user = userEvent.setup();
    const toastError = vi.spyOn(toast, 'error');
    fakeLink.mock('getAudioSinkDevices').mockResolvedValue([{ id: 'hp', name: 'Headphones', isDefault: false }]);
    fakeLink.mock('setAudioSinkMuted').mockRejectedValueOnce(new Error('busy'));
    fakeLink.mock('kickAudioSinkListener').mockRejectedValueOnce(new Error('gone'));
    fakeLink.mock('switchAudioSinkDevice').mockRejectedValueOnce(new Error('in use'));
    renderTab();
    await user.click(screen.getByRole('button', { name: 'Start Session' }));
    await screen.findByText('Active listeners (0)');
    act(() => fakeLink.emit('onAudioSinkListenerJoined', 'l1', 'Pixel'));

    await user.click(screen.getByRole('button', { name: 'Mute' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Mute' })).toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: 'Disconnect Pixel' }));
    await user.click(screen.getByRole('button', { name: /Capture output device/ }));
    await user.click(screen.getByRole('option', { name: 'Headphones' }));
    await waitFor(() => expect(toastError).toHaveBeenCalledTimes(3));
    expect(toastError.mock.calls.map((c) => c[0])).toEqual([
      'That did not work: busy',
      'That did not work: gone',
      'Could not switch the output device: in use',
    ]);
    toastError.mockRestore();
  });
});

describe('AudioSinkTab scanning', () => {
  it('joins the address read from a scanned QR code', async () => {
    const user = userEvent.setup();
    renderTab();
    await user.click(screen.getByRole('button', { name: 'Scan QR code' }));
    await user.click(screen.getByRole('button', { name: 'Decoded' }));
    expect(screen.queryByRole('button', { name: 'Decoded' })).not.toBeInTheDocument();
    expect(fakeLink.mock('joinAudioSinkGuest')).toHaveBeenCalledWith('link:10.0.0.90:7003');
  });
});

describe('AudioSinkTab local outputs', () => {
  const outputs = {
    source: 'Speakers',
    outputs: [
      { id: 'a', name: 'Headphones A', on: false, delayMs: 120, volume: 1 },
      { id: 'b', name: 'Headphones B', on: true, delayMs: 0, volume: 0.5 },
    ],
  };

  it('turns an output on with its saved delay and volume, and shows sliders only while it plays', async () => {
    const user = userEvent.setup();
    fakeLink.mock('getLocalOutputs').mockResolvedValue(outputs);
    renderTab();
    const a = await screen.findByRole('switch', { name: 'Headphones A' });
    expect(a).not.toBeChecked();
    expect(screen.getByText(/what Speakers plays/)).toBeInTheDocument();
    expect(screen.queryByRole('slider', { name: 'Delay for Headphones A' })).not.toBeInTheDocument();
    expect(screen.getByRole('slider', { name: 'Delay for Headphones B' })).toBeInTheDocument();

    await user.click(a);
    expect(fakeLink.mock('setLocalOutput')).toHaveBeenCalledWith('a', true, 120, 1);
    expect(await screen.findByRole('slider', { name: 'Delay for Headphones A' })).toBeInTheDocument();

    fireEvent.change(screen.getByRole('slider', { name: 'Delay for Headphones A' }), { target: { value: '200' } });
    expect(fakeLink.mock('setLocalOutput')).toHaveBeenLastCalledWith('a', true, 200, 1);
    expect(screen.getByText('200 ms')).toBeInTheDocument();
  });

  it('keeps an output off and says why when it cannot start', async () => {
    const user = userEvent.setup();
    fakeLink.mock('getLocalOutputs').mockResolvedValue(outputs);
    fakeLink.mock('setLocalOutput').mockRejectedValueOnce({ code: 'refused', message: 'This is the output being copied' });
    renderTab();
    const a = await screen.findByRole('switch', { name: 'Headphones A' });
    await user.click(a);
    expect(await screen.findByRole('alert')).toHaveTextContent('This is the output being copied');
    expect(a).not.toBeChecked();
  });

  it('is not offered on a phone or where the platform cannot copy', async () => {
    fakeLink.mock('getLocalOutputs').mockResolvedValue(outputs);
    const { unmount } = renderTab(true);
    await waitFor(() => expect(screen.getByText('Join a Session')).toBeInTheDocument());
    expect(screen.queryByText('Play on more outputs')).not.toBeInTheDocument();
    unmount();
    fakeLink.unsupport('localOutputs');
    renderTab();
    expect(screen.queryByText('Play on more outputs')).not.toBeInTheDocument();
  });
});

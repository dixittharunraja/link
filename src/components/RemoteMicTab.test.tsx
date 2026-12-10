// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { fakeLink } from '../test/fakeLink';
import RemoteMicTab from './RemoteMicTab';
import { toast } from '../utils/toast';
import type { PeerDevice } from '../types/peer';

vi.mock('qrcode', () => ({ default: { toDataURL: () => Promise.resolve('data:image/png;base64,QR') } }));
// The camera scanner is covered by its own tests; here a decoded code is all that matters.
vi.mock('./ModalDialog', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./ModalDialog')>()),
  // The scanner hands over the addresses, already read out of the link: code (extractHost in dialogs/qrScan.ts).
  ScannerModal: ({ open, onDecoded }: { open: boolean; onDecoded: (text: string) => void }) =>
    open ? <button type="button" onClick={() => onDecoded('10.0.0.90')}>Decoded</button> : null,
}));

const identity = { deviceId: 'me', deviceName: 'Phone', ipAddress: '192.168.1.50' };
const peers = new Map<string, PeerDevice>([['p1', { deviceId: 'p1', name: 'Pixel', trusted: true }]]);

function renderTab(isMobile: boolean) {
  return render(<RemoteMicTab peers={peers} localIdentity={identity} isMobile={isMobile} />);
}

describe('RemoteMicTab on a computer (listener)', () => {
  it('picks the virtual cable as the output when one is installed', async () => {
    fakeLink.mock('getAudioOutputDevices').mockResolvedValue([
      { id: 'spk', name: 'Speakers', isDefault: true },
      { id: 'cable', name: 'CABLE Input (VB-Audio Virtual Cable)', isDefault: false },
    ]);
    renderTab(false);
    expect(await screen.findByRole('button', { name: /Output target device: CABLE Input/ })).toBeInTheDocument();
    expect(fakeLink.mock('setRemoteMicOutputDevice')).toHaveBeenCalledWith('cable');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('warns about a missing driver, offers the download, and re-checks', async () => {
    const user = userEvent.setup();
    fakeLink.mock('getAudioOutputDevices').mockResolvedValue([
      { id: 'hp', name: 'Headphones', isDefault: false },
      { id: 'spk', name: 'Speakers', isDefault: true },
    ]);
    renderTab(false);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Virtual audio driver missing');
    // Without a cable the default output is used.
    expect(screen.getByRole('button', { name: /Output target device: Speakers \(Default\)/ })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Download VB-CABLE (free)' }));
    expect(fakeLink.mock('openExternal')).toHaveBeenCalledWith('https://vb-audio.com/Cable/');

    fakeLink.mock('getAudioOutputDevices').mockResolvedValue([{ id: 'c', name: 'VB-Cable', isDefault: false }]);
    await user.click(screen.getByRole('button', { name: 'Verify installation' }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  });

  it('treats a failed device query as no driver', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    fakeLink.mock('getAudioOutputDevices').mockRejectedValue(new Error('wasapi'));
    renderTab(false);
    expect(await screen.findByRole('alert')).toHaveTextContent('Virtual audio driver missing');
  });

  it('joins a phone by address, verifies the PIN and plays with a volume boost', async () => {
    const user = userEvent.setup();
    renderTab(false);
    await user.type(screen.getByPlaceholderText("Host's IP address"), '10.0.0.7{Enter}');
    expect(fakeLink.mock('joinRemoteMicGuest')).toHaveBeenCalledWith('10.0.0.7');
    expect(screen.getByText('Connecting to 10.0.0.7...')).toBeInTheDocument();
    act(() => fakeLink.emit('onRemoteMicPinComputed', '6060'));
    expect(screen.getByText('6060')).toBeInTheDocument();
    act(() => fakeLink.emit('onRemoteMicAdmitted'));
    expect(screen.getByRole('status')).toHaveTextContent('Receiving microphone from 10.0.0.7');

    fireEvent.change(screen.getByRole('slider', { name: 'Volume' }), { target: { value: '2.5' } });
    expect(fakeLink.mock('setRemoteMicVolume')).toHaveBeenLastCalledWith(2.5);

    await user.click(screen.getByRole('button', { name: 'Disconnect' }));
    expect(fakeLink.mock('leaveRemoteMic')).toHaveBeenCalled();
    expect(await screen.findByRole('button', { name: 'Connect' })).toBeInTheDocument();
  });

  it('joins a paired phone with its token', async () => {
    const user = userEvent.setup();
    renderTab(false);
    act(() => fakeLink.emit('onRemoteMicPairedSessionStarted', 'p1', 'tok', '10.0.0.8'));
    expect(screen.getByText('Pixel is sharing its microphone')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Join stream' }));
    expect(fakeLink.mock('joinRemoteMicPaired')).toHaveBeenCalledWith('p1', 'tok', 'Pixel');
    expect(screen.queryByText('Pixel is sharing its microphone')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(fakeLink.mock('leaveRemoteMic')).toHaveBeenCalled();
  });

  it('drops paired sessions that end or whose device disconnects', () => {
    renderTab(false);
    act(() => {
      fakeLink.emit('onRemoteMicPairedSessionStarted', 'p1', 't', '10.0.0.8');
      fakeLink.emit('onRemoteMicPairedSessionStarted', 'p9', 't', '10.0.0.9');
    });
    act(() => fakeLink.emit('onRemoteMicPairedSessionEnded', 'p1'));
    act(() => fakeLink.emit('onDeviceDisconnected', 'p9'));
    expect(screen.queryByRole('button', { name: 'Join stream' })).not.toBeInTheDocument();
  });

  it('shows rejection, removal and errors on the connect screen', async () => {
    const user = userEvent.setup();
    renderTab(false);
    await user.type(screen.getByPlaceholderText("Host's IP address"), '10.0.0.7');
    await user.click(screen.getByRole('button', { name: 'Connect' }));
    act(() => fakeLink.emit('onRemoteMicClosed', 'blocked'));
    expect(screen.getByText('Rejected by host')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Connect' }));
    act(() => fakeLink.emit('onRemoteMicAdmitted'));
    act(() => fakeLink.emit('onRemoteMicEnded', 'removed by host'));
    expect(screen.getByText('Removed by host')).toBeInTheDocument();

    act(() => fakeLink.emit('onRemoteMicError', 'mic busy'));
    expect(screen.getByText('mic busy')).toBeInTheDocument();
  });

  it('restores a stream it is already receiving, and reports a failed leave', async () => {
    const user = userEvent.setup();
    const toastError = vi.spyOn(toast, 'error');
    fakeLink.mock('getRemoteMicStatus').mockResolvedValue({ streaming: true });
    fakeLink.mock('leaveRemoteMic').mockRejectedValue(new Error('nope'));
    renderTab(false);
    expect(await screen.findByRole('status')).toHaveTextContent('Receiving microphone from');
    await user.click(screen.getByRole('button', { name: 'Disconnect' }));
    expect(toastError).toHaveBeenCalledWith('Could not stop the session: nope');
  });

  it('never offers hosting on a computer', () => {
    renderTab(false);
    expect(screen.queryByRole('button', { name: 'Start Session' })).not.toBeInTheDocument();
  });
});

describe('RemoteMicTab on a phone (host)', () => {
  it('starts hosting, shows the QR code and waits for a computer', async () => {
    const user = userEvent.setup();
    renderTab(true);
    expect(fakeLink.mock('getAudioOutputDevices')).not.toHaveBeenCalled();
    expect(screen.queryByPlaceholderText("Host's IP address")).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Start Session' }));
    expect(fakeLink.mock('startRemoteMic')).toHaveBeenCalled();
    expect(await screen.findByRole('img', { name: 'Remote Mic QR code' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(/Waiting for a device to connect/);
  });

  it('explains a microphone Android refused to start in the background', async () => {
    const user = userEvent.setup();
    fakeLink.mock('startRemoteMic').mockRejectedValueOnce(new Error('foreground service type microphone not allowed'));
    renderTab(true);
    await user.click(screen.getByRole('button', { name: 'Start Session' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not start the microphone (foreground service type microphone not allowed).');
    expect(alert).toHaveTextContent('open Link on this device and try again');
    expect(screen.queryByRole('img', { name: 'Remote Mic QR code' })).not.toBeInTheDocument();
  });

  it('reports a failed start', async () => {
    const user = userEvent.setup();
    fakeLink.mock('startRemoteMic').mockResolvedValueOnce({ started: false });
    renderTab(true);
    await user.click(screen.getByRole('button', { name: 'Start Session' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not start the session:');
    fakeLink.mock('startRemoteMic').mockRejectedValueOnce(new Error('mic denied'));
    await user.click(screen.getByRole('button', { name: 'Start Session' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('mic denied'));
  });

  it('admits listeners after asking, and mutes, kicks and blocks them', async () => {
    const user = userEvent.setup();
    fakeLink.mock('getRemoteMicStatus').mockResolvedValue({ hosting: true, listeners: [{ id: 'a', label: 'Desk PC' }] });
    renderTab(true);
    expect(await screen.findByText('Desk PC')).toBeInTheDocument();

    act(() => {
      fakeLink.emit('onRemoteMicGuestPinPending', 'g1', '1111', '10.0.0.70', 'Office PC');
      fakeLink.emit('onRemoteMicGuestPinPending', 'g2', '2222', '10.0.0.71', 'B');
      fakeLink.emit('onRemoteMicGuestPinPending', 'g3', '3333', '10.0.0.72', 'C');
    });
    expect(screen.getByText(/Office PC wants to receive your microphone/)).toBeInTheDocument();
    await user.click(screen.getAllByRole('button', { name: 'Accept' })[0]);
    expect(fakeLink.mock('acceptRemoteMicGuest')).toHaveBeenCalledWith('g1');
    await user.click(screen.getAllByRole('button', { name: 'Reject' })[0]);
    expect(fakeLink.mock('rejectRemoteMicGuest')).toHaveBeenCalledWith('g2');
    await user.click(screen.getByRole('button', { name: 'Block' }));
    expect(fakeLink.mock('blockRemoteMicGuest')).toHaveBeenCalledWith('g3');

    act(() => fakeLink.emit('onRemoteMicListenerJoined', 'g1', 'Office PC'));
    await user.click(screen.getByRole('button', { name: 'Disconnect Office PC' }));
    expect(fakeLink.mock('kickRemoteMicListener')).toHaveBeenCalledWith('g1');
    await user.click(screen.getByRole('button', { name: 'Block Desk PC' }));
    expect(fakeLink.mock('blockRemoteMicListener')).toHaveBeenCalledWith('a');
    act(() => fakeLink.emit('onRemoteMicListenerLeft', 'a'));
    expect(screen.queryByText('Desk PC')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Mute' }));
    expect(fakeLink.mock('setRemoteMicMuted')).toHaveBeenCalledWith(true);

    act(() => fakeLink.emit('onRemoteMicError', 'capture lost'));
    expect(screen.getByRole('alert')).toHaveTextContent('capture lost');
  });

  it('ends hosting even when the native stop fails', async () => {
    const user = userEvent.setup();
    const toastError = vi.spyOn(toast, 'error');
    fakeLink.mock('getRemoteMicStatus').mockResolvedValue({ hosting: true });
    fakeLink.mock('endRemoteMic').mockRejectedValue(new Error('stuck'));
    renderTab(true);
    await user.click(await screen.findByRole('button', { name: 'End Session' }));
    expect(toastError).toHaveBeenCalledWith('Could not stop the session: stuck');
    expect(await screen.findByRole('button', { name: 'Start Session' })).toBeInTheDocument();
  });

  it('unsubscribes every event on close', () => {
    const { unmount } = renderTab(true);
    expect(fakeLink.listenerCount('onRemoteMicAdmitted')).toBe(1);
    unmount();
    expect(fakeLink.listenerCount('onRemoteMicAdmitted')).toBe(0);
    expect(fakeLink.listenerCount('onDeviceDisconnected')).toBe(0);
  });
});

describe('RemoteMicTab when a request fails', () => {
  it('ends the connecting card with the reason when a join cannot be sent', async () => {
    const user = userEvent.setup();
    fakeLink.mock('joinRemoteMicGuest').mockRejectedValueOnce(new Error('no route'));
    renderTab(false);
    await user.type(screen.getByPlaceholderText("Host's IP address"), '10.0.0.7{Enter}');
    expect(await screen.findByText('Could not join the session: no route')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Connect' })).toBeInTheDocument();
  });

  it('keeps a paired session joinable when joining it fails', async () => {
    const user = userEvent.setup();
    fakeLink.mock('joinRemoteMicPaired').mockRejectedValueOnce(new Error('token expired'));
    renderTab(false);
    act(() => fakeLink.emit('onRemoteMicPairedSessionStarted', 'p1', 'tok', '10.0.0.8'));
    await user.click(screen.getByRole('button', { name: 'Join stream' }));
    expect(await screen.findByText(/token expired/)).toBeInTheDocument();
    expect(screen.getByText('Pixel is sharing its microphone')).toBeInTheDocument();
  });

  it('reports an output device the PC cannot play to', async () => {
    const toastError = vi.spyOn(toast, 'error');
    fakeLink.mock('getAudioOutputDevices').mockResolvedValue([{ id: 'spk', name: 'Speakers', isDefault: true }]);
    fakeLink.mock('setRemoteMicOutputDevice').mockRejectedValueOnce(new Error('unplugged'));
    renderTab(false);
    await waitFor(() => expect(toastError).toHaveBeenCalledWith('Could not play the microphone on that device: unplugged'));
    toastError.mockRestore();
  });

  it('on a phone, puts the mute back when it cannot be applied and blocks a second start while starting', async () => {
    const user = userEvent.setup();
    const toastError = vi.spyOn(toast, 'error');
    let finishStart: (v: { started: boolean }) => void = () => {};
    fakeLink.mock('startRemoteMic').mockImplementationOnce(() => new Promise((resolve) => { finishStart = resolve; }));
    fakeLink.mock('setRemoteMicMuted').mockRejectedValueOnce(new Error('busy'));
    renderTab(true);
    await user.click(screen.getByRole('button', { name: 'Start Session' }));
    expect(screen.getByRole('button', { name: 'Starting…' })).toBeDisabled();
    await act(async () => finishStart({ started: true }));
    await user.click(await screen.findByRole('button', { name: 'Mute' }));
    await waitFor(() => expect(toastError).toHaveBeenCalledWith('That did not work: busy'));
    expect(screen.getByRole('button', { name: 'Mute' })).toBeInTheDocument();
    toastError.mockRestore();
  });
});

describe('RemoteMicTab scanning', () => {
  it('joins the host address read from a scanned QR code', async () => {
    const user = userEvent.setup();
    renderTab(false);
    await user.click(screen.getByRole('button', { name: 'Scan QR code' }));
    await user.click(screen.getByRole('button', { name: 'Decoded' }));
    expect(fakeLink.mock('joinRemoteMicGuest')).toHaveBeenCalledWith('10.0.0.90');
  });

  it('joins a paired host it scanned with the session token, not the PIN', async () => {
    const user = userEvent.setup();
    renderTab(false);
    act(() => fakeLink.emit('onRemoteMicPairedSessionStarted', 'p1', 'tok', '10.0.0.90'));
    await user.click(screen.getByRole('button', { name: 'Scan QR code' }));
    await user.click(screen.getByRole('button', { name: 'Decoded' }));
    expect(fakeLink.mock('joinRemoteMicPaired')).toHaveBeenCalledWith('p1', 'tok', 'Pixel');
    expect(fakeLink.mock('joinRemoteMicGuest')).not.toHaveBeenCalled();
  });
});

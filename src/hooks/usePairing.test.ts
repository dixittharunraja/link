// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { useRef, useState } from 'react';
import { fakeLink } from '../test/fakeLink';
import { usePairing } from './usePairing';
import type { PeerMap } from '../state/peerMaps';
import type { ModalDialogProps } from '../components/ModalDialog';
import type { DevicePermissions } from './useDevices';

const FP = 'a'.repeat(64);
const TOKEN = 'b'.repeat(32);

function setup(initialPeers: PeerMap = new Map()) {
  const addLog = vi.fn();
  const showInfo = vi.fn();
  const refreshDevices = vi.fn();
  const onPaired = vi.fn();
  const hook = renderHook(() => {
    const [peers, setPeers] = useState<PeerMap>(initialPeers);
    const peersRef = useRef(peers);
    peersRef.current = peers;
    const [modal, setActiveModal] = useState<ModalDialogProps | null>(null);
    const [perms, setDevicePermissions] = useState<DevicePermissions>({});
    const pairing = usePairing({
      peers, peersRef, setPeers, setDevicePermissions, refreshDevices,
      localIdentity: { deviceId: 'me', deviceName: 'Me', ipAddress: '192.168.1.10', ipAddresses: ['192.168.1.10', '10.0.0.5'] },
      addLog, setActiveModal, showInfo, onPaired,
    });
    return { ...pairing, peers, modal, perms };
  });
  return { addLog, showInfo, refreshDevices, onPaired, ...hook };
}

const phonePeers = (): PeerMap => new Map([['phone-123456789', { deviceId: 'phone-123456789', name: 'Pixel', trusted: false, connected: true }]]);

afterEach(() => {
  vi.useRealTimers();
});

describe('usePairing: outgoing by id (pairing v2)', () => {
  it('shows the code once the other device answered, and cancelling cancels the pairing', async () => {
    fakeLink.mock('requestPairing').mockResolvedValue('482913');
    const { result } = setup(phonePeers());
    act(() => result.current.handlePair('phone-123456789'));
    await waitFor(() => expect(result.current.modal?.type).toBe('pin'));
    expect(result.current.modal).toMatchObject({ title: 'Pairing with Pixel', pin: '482913' });
    act(() => result.current.modal?.onCancel?.());
    expect(fakeLink.mock('cancelPairing')).toHaveBeenCalledWith('phone-123456789');
    expect(result.current.modal).toBeNull();
  });

  it('shows nothing when no code came back (onPairingFailed explains)', async () => {
    fakeLink.mock('requestPairing').mockResolvedValue(null);
    const { result, addLog, showInfo } = setup(phonePeers());
    act(() => result.current.handlePair('phone-123456789'));
    await waitFor(() => expect(addLog).toHaveBeenCalledWith('Pairing with Pixel did not start'));
    expect(result.current.modal).toBeNull();
    expect(showInfo).not.toHaveBeenCalled();
  });

  it('explains a request that could not be sent (for example an outdated peer)', async () => {
    fakeLink.mock('requestPairing').mockRejectedValue(new Error('The other device runs an older Link; update it to pair'));
    const { result, showInfo } = setup();
    act(() => result.current.handlePair('unknown-device-id'));
    await waitFor(() => expect(showInfo).toHaveBeenCalledWith('Could not start pairing', 'The other device runs an older Link; update it to pair'));
  });

  it('accepts a plain string rejection and falls back to a generic reason', async () => {
    fakeLink.mock('requestPairing').mockRejectedValueOnce('version mismatch');
    const { result, showInfo } = setup();
    act(() => result.current.handlePair('x'));
    await waitFor(() => expect(showInfo).toHaveBeenCalledWith('Could not start pairing', 'version mismatch'));
    fakeLink.mock('requestPairing').mockRejectedValueOnce({});
    act(() => result.current.handlePair('x'));
    await waitFor(() => expect(showInfo).toHaveBeenCalledWith('Could not start pairing', 'Could not reach the device'));
  });
});

describe('usePairing: outgoing by address or QR', () => {
  it('refuses to pair with its own addresses', () => {
    const { result, showInfo } = setup();
    act(() => result.current.handleConnect('192.168.1.10, 10.0.0.5:1716, 127.0.0.1'));
    expect(showInfo).toHaveBeenCalledWith('Connection blocked', 'A device cannot connect to itself.');
    expect(fakeLink.mock('requestPairingByIp')).not.toHaveBeenCalled();
  });

  it('passes a scanned QR proof along and shows the waiting dialog when verified', async () => {
    fakeLink.mock('requestPairingByIp').mockResolvedValue({ pin: '111222', deviceId: 'pc-abcdefgh', verified: true });
    const { result } = setup();
    act(() => result.current.handleConnect(`linkpair:192.168.1.30,192.168.1.10:1716:${FP}:${TOKEN}`));
    expect(fakeLink.mock('requestPairingByIp')).toHaveBeenCalledWith('192.168.1.30', { fingerprint: FP, token: TOKEN });
    await waitFor(() => expect(result.current.modal?.title).toBe('Waiting for approval'));
    act(() => result.current.modal?.onConfirm?.());
    expect(fakeLink.mock('cancelPairing')).toHaveBeenCalledWith('pc-abcdefgh');
    expect(result.current.modal).toBeNull();
  });

  it('shows the code for an unverified pairing by address', async () => {
    fakeLink.mock('requestPairingByIp').mockResolvedValue({ pin: '999000', deviceId: 'pc-abcdefgh' });
    const { result } = setup();
    act(() => result.current.handleConnect('192.168.1.40'));
    expect(fakeLink.mock('requestPairingByIp')).toHaveBeenCalledWith('192.168.1.40', undefined);
    await waitFor(() => expect(result.current.modal).toMatchObject({ type: 'pin', pin: '999000', title: 'Pairing initiated' }));
  });

  it('stays quiet when the device answered without a code, and explains no answer at all', async () => {
    fakeLink.mock('requestPairingByIp').mockResolvedValueOnce({ pin: null, deviceId: 'pc-abcdefgh' });
    const { result, addLog, showInfo } = setup();
    act(() => result.current.handleConnect('192.168.1.40'));
    await waitFor(() => expect(addLog).toHaveBeenCalledWith('Pairing with pc-abcde did not start'));
    expect(showInfo).not.toHaveBeenCalled();

    fakeLink.mock('requestPairingByIp').mockResolvedValueOnce(null);
    act(() => result.current.handleConnect('192.168.1.41'));
    await waitFor(() => expect(showInfo).toHaveBeenCalledWith('Could not start pairing', expect.stringContaining('No answer from 192.168.1.41')));

    fakeLink.mock('requestPairingByIp').mockRejectedValueOnce(new Error('refused'));
    act(() => result.current.handleConnect('192.168.1.42'));
    await waitFor(() => expect(showInfo).toHaveBeenCalledWith('Could not start pairing', 'refused'));
  });
});

describe('usePairing: events', () => {
  it('keeps an incoming request until it fails for that device', async () => {
    const { result, showInfo } = setup();
    await waitFor(() => expect(fakeLink.listenerCount('onIncomingPairRequest')).toBe(1));
    act(() => fakeLink.emit('onIncomingPairRequest', 'tv-12345678', 'Lounge TV', 'tv', '424242', false));
    expect(result.current.activePairRequest).toEqual({ deviceId: 'tv-12345678', deviceName: 'Lounge TV', deviceType: 'tv', verificationKey: '424242', viaQr: false });

    act(() => fakeLink.emit('onPairingFailed', 'someone-else', 'Timed out', 'unreachable'));
    expect(result.current.activePairRequest).not.toBeNull();

    act(() => fakeLink.emit('onPairingFailed', 'tv-12345678', 'Timed out', 'unreachable'));
    expect(result.current.activePairRequest).toBeNull();
    expect(showInfo).toHaveBeenCalledWith('Pairing failed', 'Pairing with Lounge TV failed: Timed out');
  });

  it('does not report a pairing the user cancelled, whatever the message says', async () => {
    const { showInfo } = setup();
    await waitFor(() => expect(fakeLink.listenerCount('onPairingFailed')).toBe(1));
    act(() => fakeLink.emit('onPairingFailed', 'abcdefghijk', 'Anything at all', 'cancelled'));
    expect(showInfo).not.toHaveBeenCalled();
  });

  it('explains a version mismatch in its own words', async () => {
    const { showInfo } = setup();
    await waitFor(() => expect(fakeLink.listenerCount('onPairingFailed')).toBe(1));
    act(() => fakeLink.emit('onPairingFailed', 'abcdefghijk', 'English text from native code', 'version'));
    expect(showInfo).toHaveBeenCalledWith('Pairing failed', expect.stringContaining('different versions of Link'));
  });

  it('warns when a used QR code is tried again', async () => {
    const { showInfo, addLog } = setup();
    await waitFor(() => expect(fakeLink.listenerCount('onPairingBlocked')).toBe(1));
    act(() => fakeLink.emit('onPairingBlocked', ''));
    expect(showInfo).toHaveBeenCalledWith('Another device tried to pair', expect.stringContaining('A device tried to use the QR code'));
    act(() => fakeLink.emit('onIncomingPairRequest', 'q-1234567890', '', undefined, null, true));
    expect(addLog).toHaveBeenCalledWith('Pair request received from q-123456 (scanned the QR code)');
  });

  it('marks the device trusted, refreshes, resyncs twice and reports success', async () => {
    vi.useFakeTimers();
    fakeLink.mock('getPermissions').mockResolvedValue({ 'phone-123456789': { fileaccess: true } });
    const { result, refreshDevices, onPaired } = setup(phonePeers());
    expect(fakeLink.listenerCount('onPairingSuccessful')).toBe(1);

    act(() => fakeLink.emit('onPairingSuccessful', 'phone-123456789'));
    expect(result.current.peers.get('phone-123456789')).toMatchObject({ trusted: true, connected: true });
    expect(refreshDevices).toHaveBeenCalled();
    expect(onPaired).toHaveBeenCalledWith('phone-123456789', 'Pixel');
    expect(fakeLink.mock('resyncDevices')).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    expect(fakeLink.mock('resyncDevices')).toHaveBeenCalledTimes(2);
    expect(result.current.perms).toEqual({ 'phone-123456789': { fileaccess: true } });
  });

  it('names a new device from its pair request, or by its id', async () => {
    fakeLink.mock('getPermissions').mockRejectedValue(new Error('nope'));
    const { onPaired, addLog } = setup();
    await waitFor(() => expect(fakeLink.listenerCount('onPairingSuccessful')).toBe(1));
    act(() => fakeLink.emit('onIncomingPairRequest', 'tv-12345678', 'Lounge TV', 'tv', '1', false));
    act(() => fakeLink.emit('onPairingSuccessful', 'tv-12345678'));
    expect(onPaired).toHaveBeenLastCalledWith('tv-12345678', 'Lounge TV');
    act(() => fakeLink.emit('onPairingSuccessful', 'zzzzzzzzzzzz'));
    expect(onPaired).toHaveBeenLastCalledWith('zzzzzzzzzzzz', 'zzzzzzzz');
    await waitFor(() => expect(addLog).toHaveBeenCalledWith('Failed to refresh permissions after pairing: nope'));
  });
});

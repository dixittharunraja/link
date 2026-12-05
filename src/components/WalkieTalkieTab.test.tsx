// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { fakeLink } from '../test/fakeLink';
import { FakeAudioContext, FakeMediaStream, FakePeerConnection, installMediaFakes, type MediaFakes } from '../test/media';
import WalkieTalkieTab from './WalkieTalkieTab';
import { toast } from '../utils/toast';
import type { PeerDevice } from '../types/peer';
import type { WalkieTalkieBody } from '../types/link';

vi.mock('qrcode', () => ({ default: { toDataURL: () => Promise.resolve('data:image/png;base64,QR') } }));
const permission = vi.hoisted(() => ({ granted: true }));
vi.mock('../utils/permissionPrompt', () => ({ ensureAndroidPermission: () => Promise.resolve(permission.granted) }));
// The camera scanner is covered by its own tests; here a decoded code is all that matters.
vi.mock('./ModalDialog', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./ModalDialog')>()),
  ScannerModal: ({ open, onDecoded }: { open: boolean; onDecoded: (text: string) => void }) =>
    open ? <button type="button" onClick={() => onDecoded('link:10.0.0.90:7003')}>Decoded</button> : null,
}));

// Walkie Talkie is hub and spoke: the coordinator (host) holds one WebRTC connection per member and mixes;
// a member holds one connection to the coordinator. Signaling runs over link.walkietalkie.* packets: the
// trusted channel for paired devices, the guest channel for devices joined by address.
const identity = { deviceId: 'me', deviceName: 'My PC', ipAddress: '192.168.1.70' };
const peers = new Map<string, PeerDevice>([
  ['p1', { deviceId: 'p1', name: 'Pixel', deviceType: 'phone', ipAddress: '10.0.0.21', trusted: true }],
  ['p2', { deviceId: 'p2', name: 'Laptop', deviceType: 'laptop', ipAddress: '10.0.0.22', trusted: true }],
]);
const W = 'link.walkietalkie.';

let media: MediaFakes;
beforeEach(() => {
  media = installMediaFakes();
  permission.granted = true;
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  document.querySelectorAll('audio').forEach((el) => el.remove());
});

function renderTab(props: { isMobile?: boolean; onSessionActiveChange?: (active: boolean) => void } = {}) {
  return render(
    <WalkieTalkieTab peers={peers} localIdentity={identity} isMobile={props.isMobile ?? false} onSessionActiveChange={props.onSessionActiveChange} />,
  );
}

const signal = (from: string, kind: string, body: WalkieTalkieBody) => act(() => fakeLink.emit('onWalkieTalkieSignal', from, W + kind, body));
const sent = (to: string, kind: string) =>
  fakeLink.mock('sendWalkieTalkieSignal').mock.calls.filter(([id, type]) => id === to && type === W + kind).map(([, , body]) => body);

async function startHosting(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Start Session' }));
  await screen.findByRole('img', { name: 'Walkie Talkie QR code' });
  const [, info] = fakeLink.mock('broadcastWalkieTalkieSignal').mock.calls.find(([type]) => type === W + 'session-info')!;
  return info.sessionId as string;
}

describe('WalkieTalkieTab as a member of a paired session', () => {
  it('finds sessions on open, joins one, talks and leaves', async () => {
    const user = userEvent.setup();
    const onActive = vi.fn();
    renderTab({ onSessionActiveChange: onActive });
    expect(fakeLink.mock('broadcastWalkieTalkieSignal')).toHaveBeenCalledWith(W + 'session-query', {});
    expect(onActive).toHaveBeenLastCalledWith(false);

    signal('p1', 'session-info', { sessionId: 's-1', name: 'Pixel' });
    expect(screen.getByText('Pixel has an active session')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Join' }));
    expect(media.getUserMedia).toHaveBeenCalledWith({ audio: true });
    expect(sent('p1', 'join-request')).toEqual([{ sessionId: 's-1', name: 'My PC' }]);
    expect(onActive).toHaveBeenLastCalledWith(true);
    // The host is counted before its list arrives.
    expect(screen.getByRole('status')).toHaveTextContent('Participants (2 / 64)');

    signal('p1', 'join-accepted', {
      sessionId: 's-1',
      sdp: { type: 'offer', sdp: 'x' },
      members: [{ deviceId: 'p1', name: 'Pixel' }, { deviceId: 'me', name: 'My PC' }, { deviceId: 'p2', name: 'Laptop' }],
    });
    await waitFor(() => expect(sent('p1', 'rtc-answer')).toHaveLength(1));
    const pc = FakePeerConnection.instances[0];
    expect(pc.setRemoteDescription).toHaveBeenCalledWith({ type: 'offer', sdp: 'x' });
    // The local mic track rides on a sendrecv transceiver.
    expect(pc.transceivers[0].direction).toBe('sendrecv');
    expect(screen.getByRole('status')).toHaveTextContent('Participants (3 / 64)');
    expect(screen.getByText('Laptop')).toBeInTheDocument();
    // Only the coordinator may remove members.
    expect(screen.queryByRole('button', { name: 'Disconnect Laptop' })).not.toBeInTheDocument();

    // The coordinator's mix arrives and plays through an <audio> element.
    act(() => pc.emitTrack(null));
    expect(document.querySelectorAll('audio')).toHaveLength(1);
    act(() => pc.emitIce({ candidate: 'c' }));
    expect(sent('p1', 'rtc-ice')).toEqual([{ sessionId: 's-1', candidate: { candidate: 'c' } }]);
    signal('p1', 'rtc-ice', { candidate: { candidate: 'remote' } });
    expect(pc.addIceCandidate).toHaveBeenCalled();

    signal('p1', 'member-joined', { sessionId: 's-1', deviceId: 'p3', name: 'Tablet' });
    signal('p1', 'member-joined', { sessionId: 'other', deviceId: 'p4', name: 'Nope' });
    expect(screen.getByText('Tablet')).toBeInTheDocument();
    expect(screen.queryByText('Nope')).not.toBeInTheDocument();
    signal('p1', 'member-left', { sessionId: 's-1', deviceId: 'p2' });
    expect(screen.queryByText('Laptop')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Mute' }));
    const stream = await media.getUserMedia.mock.results[0].value as FakeMediaStream;
    expect(stream.tracks[0].enabled).toBe(false);
    expect(screen.getByText('Muted')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Unmute' }));
    expect(stream.tracks[0].enabled).toBe(true);

    fireEvent.change(screen.getByRole('slider', { name: 'Volume' }), { target: { value: '0.4' } });
    expect(document.querySelector('audio')!.volume).toBeCloseTo(0.4);

    await user.click(screen.getByRole('button', { name: 'Leave' }));
    expect(sent('p1', 'leave')).toEqual([{ sessionId: 's-1' }]);
    expect(stream.tracks[0].stop).toHaveBeenCalled();
    expect(pc.close).toHaveBeenCalled();
    expect(document.querySelectorAll('audio')).toHaveLength(0);
    expect(onActive).toHaveBeenLastCalledWith(false);
    expect(screen.getByRole('button', { name: 'Start Session' })).toBeInTheDocument();
  });

  it('is told when the session is full or gone', async () => {
    const user = userEvent.setup();
    renderTab();
    signal('p1', 'session-info', { sessionId: 's-1' });
    expect(screen.getByText('Pixel has an active session')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Join' }));
    signal('p1', 'join-rejected', { reason: 'full' });
    expect(screen.getByRole('alert')).toHaveTextContent('That session is full');

    await user.click(screen.getByRole('button', { name: 'Join' }));
    signal('p1', 'join-rejected', { reason: 'not-found' });
    expect(screen.getByRole('alert')).toHaveTextContent('That session is no longer available');
  });

  it('ends when the coordinator ends the session or disconnects', async () => {
    const user = userEvent.setup();
    renderTab();
    signal('p1', 'session-info', { sessionId: 's-1', name: 'Pixel' });
    await user.click(screen.getByRole('button', { name: 'Join' }));
    signal('p1', 'session-ended', { sessionId: 's-1' });
    expect(screen.getByRole('button', { name: 'Start Session' })).toBeInTheDocument();
    // An ended session is no longer offered.
    expect(screen.queryByText('Pixel has an active session')).not.toBeInTheDocument();

    signal('p1', 'session-info', { sessionId: 's-2', name: 'Pixel' });
    await user.click(screen.getByRole('button', { name: 'Join' }));
    expect(screen.getByRole('button', { name: 'Leave' })).toBeInTheDocument();
    act(() => fakeLink.emit('onDeviceDisconnected', 'p1'));
    expect(screen.queryByRole('button', { name: 'Leave' })).not.toBeInTheDocument();
  });

  it('joins a paired device typed by address over the trusted channel', async () => {
    const user = userEvent.setup();
    renderTab();
    await user.type(screen.getByPlaceholderText("Host's IP address"), 'link:10.0.0.21:7003{Enter}');
    // Not hosting as far as this device knows: it asks first.
    expect(sent('p1', 'session-query')).toEqual([{}]);
    expect(screen.getByRole('dialog', { name: 'Connecting…' })).toBeInTheDocument();
    signal('p1', 'session-info', { sessionId: 's-9', name: 'Pixel' });
    await waitFor(() => expect(sent('p1', 'join-request')).toEqual([{ sessionId: 's-9', name: 'My PC' }]));
    expect(fakeLink.mock('joinWalkieTalkieGuest')).not.toHaveBeenCalled();
  });

  it('joins a discovered paired session straight away when its address is typed', async () => {
    const user = userEvent.setup();
    renderTab();
    signal('p2', 'session-info', { sessionId: 's-L' });
    await user.type(screen.getByPlaceholderText("Host's IP address"), '10.0.0.22');
    await user.click(screen.getByRole('button', { name: 'Connect' }));
    await waitFor(() => expect(sent('p2', 'join-request')).toHaveLength(1));
    expect(sent('p2', 'session-query')).toHaveLength(0);
  });

  it('gives up on a paired device that is not hosting', () => {
    vi.useFakeTimers();
    renderTab();
    fireEvent.change(screen.getByPlaceholderText("Host's IP address"), { target: { value: '10.0.0.21' } });
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(screen.getByRole('alert')).toHaveTextContent('No active session found on Pixel');
  });

  it('reports a denied microphone when joining', async () => {
    const user = userEvent.setup();
    media.getUserMedia.mockRejectedValueOnce(new Error('NotAllowedError'));
    renderTab();
    signal('p1', 'session-info', { sessionId: 's-1' });
    await user.click(screen.getByRole('button', { name: 'Join' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Microphone access denied: NotAllowedError');
    expect(sent('p1', 'join-request')).toHaveLength(0);
  });

  it('on a phone, explains a declined microphone permission', async () => {
    const user = userEvent.setup();
    permission.granted = false;
    renderTab({ isMobile: true });
    await user.click(screen.getByRole('button', { name: 'Start Session' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Walkie Talkie needs the microphone');
    expect(media.getUserMedia).not.toHaveBeenCalled();
  });
});

describe('WalkieTalkieTab as the coordinator', () => {
  it('admits paired members, mixes their audio and removes them', async () => {
    const user = userEvent.setup();
    renderTab();
    const sessionId = await startHosting(user);
    expect(fakeLink.mock('startWalkieTalkieGuestListener')).toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent('Participants (1 / 64)');
    const ctx = FakeAudioContext.instances[0];
    expect(ctx.sources).toHaveLength(1); // the coordinator's own mic

    // Someone asks about sessions: they are told about this one.
    signal('p2', 'session-query', {});
    expect(sent('p2', 'session-info')).toEqual([{ sessionId, name: 'My PC' }]);

    signal('p1', 'join-request', { sessionId, name: 'Pixel' });
    await waitFor(() => expect(sent('p1', 'join-accepted')).toHaveLength(1));
    expect(sent('p1', 'join-accepted')[0]).toMatchObject({
      sessionId,
      members: [{ deviceId: 'me', name: 'My PC' }],
      sdp: { type: 'offer', sdp: 'offer-sdp' },
    });
    expect(screen.getByRole('status')).toHaveTextContent('Participants (2 / 64)');
    const pc1 = FakePeerConnection.instances[0];
    expect(pc1.addTransceiver).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ direction: 'sendrecv' }));

    signal('p2', 'join-request', { sessionId });
    await waitFor(() => expect(sent('p1', 'member-joined')).toEqual([{ sessionId, deviceId: 'p2', name: 'Laptop' }]));
    const pc2 = FakePeerConnection.instances[1];

    // Pixel's voice arrives: it is monitored here and fed into Laptop's mix, not its own.
    act(() => pc1.emitTrack());
    expect(document.querySelectorAll('audio')).toHaveLength(1);
    const pixelSource = ctx.sources[1];
    expect(pixelSource.connect).toHaveBeenCalledWith(ctx.destinations[1]);
    expect(pixelSource.connect).not.toHaveBeenCalledWith(ctx.destinations[0]);

    act(() => pc1.emitIce({ c: 1 }));
    expect(sent('p1', 'rtc-ice')).toEqual([{ sessionId, candidate: { c: 1 } }]);
    signal('p1', 'rtc-answer', { sdp: { type: 'answer', sdp: 'a' } });
    expect(pc1.setRemoteDescription).toHaveBeenCalledWith({ type: 'answer', sdp: 'a' });

    fireEvent.change(screen.getByRole('slider', { name: 'Volume' }), { target: { value: '0.5' } });
    expect(document.querySelector('audio')!.volume).toBeCloseTo(0.5);

    // A join for another session is turned away.
    signal('p3', 'join-request', { sessionId: 'stale' });
    expect(sent('p3', 'join-rejected')).toEqual([{ sessionId: 'stale', reason: 'not-found' }]);

    await user.click(screen.getByRole('button', { name: 'Disconnect Pixel' }));
    expect(sent('p1', 'session-ended')).toEqual([{ sessionId }]);
    expect(sent('p2', 'member-left')).toEqual([{ sessionId, deviceId: 'p1' }]);
    expect(pc1.close).toHaveBeenCalled();
    expect(document.querySelectorAll('audio')).toHaveLength(0);

    await user.click(screen.getByRole('button', { name: 'Block Laptop' }));
    expect(fakeLink.mock('blockWalkieTalkieMember')).toHaveBeenCalledWith('p2', 'Laptop');
    expect(pc2.close).toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent('Participants (1 / 64)');
  });

  it('drops members that leave, fail or disconnect', async () => {
    const user = userEvent.setup();
    renderTab();
    const sessionId = await startHosting(user);
    signal('p1', 'join-request', { sessionId, name: 'Pixel' });
    signal('p2', 'join-request', { sessionId, name: 'Laptop' });
    signal('p3', 'join-request', { sessionId, name: 'Third' });
    await screen.findByText('Third');

    signal('p1', 'leave', { sessionId });
    expect(screen.queryByText('Pixel')).not.toBeInTheDocument();
    act(() => FakePeerConnection.instances[1].setState('failed'));
    expect(screen.queryByText('Laptop')).not.toBeInTheDocument();
    act(() => fakeLink.emit('onDeviceDisconnected', 'p3'));
    expect(screen.queryByText('Third')).not.toBeInTheDocument();
  });

  it('admits guests joining by address after the PIN check', async () => {
    const user = userEvent.setup();
    renderTab();
    const sessionId = await startHosting(user);

    act(() => fakeLink.emit('onWalkieTalkieGuestPinPending', 'g1', '2580', '10.0.0.50'));
    expect(screen.getByText('Walkie Talkie Request')).toBeInTheDocument();
    expect(screen.getByText('2580')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Accept' }));
    expect(fakeLink.mock('acceptWalkieTalkieGuest')).toHaveBeenCalledWith('g1');
    expect(await screen.findByText('Guest (10.0.0.50)')).toBeInTheDocument();
    await waitFor(() => expect(fakeLink.mock('sendWalkieTalkieGuestSignal')).toHaveBeenCalledWith(
      'g1', W + 'join-accepted', expect.objectContaining({ sessionId }),
    ));

    // The guest's signaling arrives through the guest channel.
    act(() => fakeLink.emit('onWalkieTalkieGuestSignal', 'g1', W + 'rtc-answer', { sdp: { type: 'answer', sdp: 'g' } }));
    expect(FakePeerConnection.instances[0].setRemoteDescription).toHaveBeenCalledWith({ type: 'answer', sdp: 'g' });

    // A paired device connecting over the guest port skips the PIN.
    act(() => fakeLink.emit('onWalkieTalkieGuestJoined', 'g2', '10.0.0.51', 'Trusted Tab'));
    expect(await screen.findByText('Trusted Tab')).toBeInTheDocument();

    act(() => {
      fakeLink.emit('onWalkieTalkieGuestPinPending', 'g3', '1', '10.0.0.52', 'R');
      fakeLink.emit('onWalkieTalkieGuestPinPending', 'g4', '2', '10.0.0.53', 'B');
    });
    await user.click(screen.getAllByRole('button', { name: 'Reject' })[0]);
    expect(fakeLink.mock('rejectWalkieTalkieGuest')).toHaveBeenCalledWith('g3');
    await user.click(screen.getByRole('button', { name: 'Block' }));
    expect(fakeLink.mock('blockWalkieTalkieGuest')).toHaveBeenCalledWith('g4');

    await user.click(screen.getByRole('button', { name: 'Disconnect Guest (10.0.0.50)' }));
    expect(fakeLink.mock('kickWalkieTalkieGuest')).toHaveBeenCalledWith('g1');
    await user.click(screen.getByRole('button', { name: 'Block Trusted Tab' }));
    expect(fakeLink.mock('blockWalkieTalkieGuest')).toHaveBeenCalledWith('g2');

    act(() => fakeLink.emit('onWalkieTalkieGuestJoined', 'g5', '10.0.0.54', 'Leaver'));
    expect(await screen.findByText('Leaver')).toBeInTheDocument();
    act(() => fakeLink.emit('onWalkieTalkieGuestLeft', 'g5'));
    expect(screen.queryByText('Leaver')).not.toBeInTheDocument();
  });

  it('ends the session for everyone', async () => {
    const user = userEvent.setup();
    renderTab();
    const sessionId = await startHosting(user);
    act(() => fakeLink.emit('onWalkieTalkieGuestJoined', 'g1', '10.0.0.50', 'Guest'));
    await screen.findByText('Guest');
    await user.click(screen.getByRole('button', { name: 'Mute' }));
    await user.click(screen.getByRole('button', { name: 'End Session' }));
    expect(fakeLink.mock('broadcastWalkieTalkieSignal')).toHaveBeenCalledWith(W + 'session-ended', { sessionId });
    expect(fakeLink.mock('sendWalkieTalkieGuestSignal')).toHaveBeenCalledWith('g1', W + 'session-ended', { sessionId });
    expect(fakeLink.mock('stopWalkieTalkieGuestListener')).toHaveBeenCalled();
    expect(FakeAudioContext.instances[0].close).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Start Session' })).toBeInTheDocument();
  });

  it('reports a microphone it cannot open', async () => {
    const user = userEvent.setup();
    media.getUserMedia.mockRejectedValueOnce('busy');
    renderTab();
    await user.click(screen.getByRole('button', { name: 'Start Session' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Microphone access denied: busy');
  });
});

describe('WalkieTalkieTab as a guest joining by address', () => {
  it('connects, shows the PIN, joins and leaves through the guest channel', async () => {
    const user = userEvent.setup();
    renderTab();
    await user.type(screen.getByPlaceholderText("Host's IP address"), '10.0.0.90, 10.1.0.90');
    await user.click(screen.getByRole('button', { name: 'Connect' }));
    expect(fakeLink.mock('joinWalkieTalkieGuest')).toHaveBeenCalledWith('10.0.0.90,10.1.0.90');
    const dialog = screen.getByRole('dialog', { name: 'Connecting…' });
    expect(within(dialog).getByText('Connecting to the session host…')).toBeInTheDocument();

    act(() => fakeLink.emit('onWalkieTalkieGuestPinComputed', '9090'));
    expect(within(dialog).getByText('9090')).toBeInTheDocument();

    act(() => fakeLink.emit('onWalkieTalkieHostSignal', W + 'join-accepted', {
      sessionId: 'host-s', sdp: { type: 'offer', sdp: 'o' }, members: [{ deviceId: 'host', name: 'Host PC' }],
    }));
    expect(await screen.findByText('Host PC')).toBeInTheDocument();
    await waitFor(() => expect(fakeLink.mock('sendWalkieTalkieGuestMessage')).toHaveBeenCalledWith(
      W + 'rtc-answer', expect.objectContaining({ sessionId: 'host-s' }),
    ));

    await user.click(screen.getByRole('button', { name: 'Leave' }));
    expect(fakeLink.mock('sendWalkieTalkieGuestMessage')).toHaveBeenCalledWith(W + 'leave', { sessionId: 'host-s' });
    expect(fakeLink.mock('leaveWalkieTalkieGuest')).toHaveBeenCalled();
  });

  it.each([
    ['onWalkieTalkieHostClosed', 'blocked', 'Rejected by host'],
    ['onWalkieTalkieHostClosed', 'removed by host', 'Removed by host'],
    ['onWalkieTalkieHostClosed', '', 'Connection lost'],
    ['onWalkieTalkieHostEnded', 'removed by host', 'Removed by host'],
    ['onWalkieTalkieHostError', 'tls reset', 'tls reset'],
  ] as const)('ends on %s(%s)', async (event, reason, message) => {
    const user = userEvent.setup();
    renderTab();
    await user.type(screen.getByPlaceholderText("Host's IP address"), '10.0.0.90{Enter}');
    act(() => fakeLink.emit(event, reason));
    expect(screen.getByRole('alert')).toHaveTextContent(message);
    expect(screen.queryByRole('dialog', { name: 'Connecting…' })).not.toBeInTheDocument();
  });

  it('cancelling the connecting card leaves', async () => {
    const user = userEvent.setup();
    renderTab();
    await user.type(screen.getByPlaceholderText("Host's IP address"), '10.0.0.90{Enter}');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(fakeLink.mock('leaveWalkieTalkieGuest')).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Connect' })).toBeInTheDocument();
  });

  it('unsubscribes from signaling when unmounted', () => {
    const { unmount } = renderTab();
    expect(fakeLink.listenerCount('onWalkieTalkieSignal')).toBe(1);
    unmount();
    expect(fakeLink.listenerCount('onWalkieTalkieSignal')).toBe(0);
    expect(fakeLink.listenerCount('onWalkieTalkieGuestPinPending')).toBe(0);
    expect(fakeLink.listenerCount('onWalkieTalkieHostSignal')).toBe(0);
    expect(fakeLink.listenerCount('onDeviceDisconnected')).toBe(0);
  });
});

describe('WalkieTalkieTab when a native call fails', () => {
  it('says so when a guest connection is refused', async () => {
    const user = userEvent.setup();
    fakeLink.mock('joinWalkieTalkieGuest').mockRejectedValueOnce(new Error('refused'));
    renderTab();
    await user.type(screen.getByPlaceholderText("Host's IP address"), '10.0.0.90{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not connect: refused');
    expect(screen.queryByRole('dialog', { name: 'Connecting…' })).not.toBeInTheDocument();
  });

  it('ignores a connection failure caused by cancelling', async () => {
    const user = userEvent.setup();
    let fail: (e: Error) => void = () => {};
    fakeLink.mock('joinWalkieTalkieGuest').mockReturnValueOnce(new Promise((_resolve, reject) => { fail = reject; }));
    renderTab();
    await user.type(screen.getByPlaceholderText("Host's IP address"), '10.0.0.90{Enter}');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await act(async () => fail(new Error('aborted')));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('leaves again when the join request cannot be delivered', async () => {
    const user = userEvent.setup();
    renderTab();
    signal('p1', 'session-info', { sessionId: 's-1', name: 'Pixel' });
    fakeLink.mock('sendWalkieTalkieSignal').mockRejectedValueOnce(new Error('offline'));
    await user.click(screen.getByRole('button', { name: 'Join' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not reach Pixel');
    expect(screen.queryByRole('button', { name: 'Leave' })).not.toBeInTheDocument();
  });

  it('reports a guest listener that would not start', async () => {
    const user = userEvent.setup();
    fakeLink.mock('startWalkieTalkieGuestListener').mockRejectedValueOnce('port busy');
    renderTab();
    await startHosting(user);
    expect(await screen.findByRole('alert')).toHaveTextContent('Devices cannot join by address: port busy');
  });

  it('reports a failed negotiation on either side', async () => {
    const user = userEvent.setup();
    vi.stubGlobal('RTCPeerConnection', class extends FakePeerConnection {
      override readonly createOffer = vi.fn(() => Promise.reject(new Error('no codecs')));
      override readonly setRemoteDescription = vi.fn(() => Promise.reject(new Error('bad sdp')));
    });
    renderTab();
    signal('p1', 'session-info', { sessionId: 's-1', name: 'Pixel' });
    await user.click(screen.getByRole('button', { name: 'Join' }));
    signal('p1', 'join-accepted', { sessionId: 's-1', sdp: { type: 'offer', sdp: 'x' } });
    expect(await screen.findByRole('alert')).toHaveTextContent('bad sdp');
    await user.click(screen.getByRole('button', { name: 'Leave' }));

    const sessionId = await startHosting(user);
    signal('p2', 'join-request', { sessionId, name: 'Laptop' });
    await waitFor(() => expect(screen.getAllByRole('alert').at(-1)).toHaveTextContent('no codecs'));
  });

  it('reports host actions the native side refused', async () => {
    const user = userEvent.setup();
    renderTab();
    await startHosting(user);
    fakeLink.mock('acceptWalkieTalkieGuest').mockRejectedValueOnce(new Error('expired'));
    act(() => fakeLink.emit('onWalkieTalkieGuestPinPending', 'g1', '2580', '10.0.0.50'));
    await user.click(screen.getByRole('button', { name: 'Accept' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('expired');
    expect(screen.queryByText('Guest (10.0.0.50)')).not.toBeInTheDocument();

    act(() => fakeLink.emit('onWalkieTalkieGuestJoined', 'g2', '10.0.0.51', 'Tab'));
    await screen.findByText('Tab');
    fakeLink.mock('kickWalkieTalkieGuest').mockRejectedValueOnce(new Error('socket gone'));
    await user.click(screen.getByRole('button', { name: 'Disconnect Tab' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('That did not work: socket gone');
  });

  it('turns joiners away once the session is full', async () => {
    const user = userEvent.setup();
    renderTab();
    const sessionId = await startHosting(user);
    for (let i = 0; i < 63; i++) signal(`m${i}`, 'join-request', { sessionId, name: `Member ${i}` });
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Participants (64 / 64)'));

    signal('late', 'join-request', { sessionId, name: 'Late' });
    expect(sent('late', 'join-rejected')).toEqual([{ sessionId, reason: 'full' }]);
    act(() => fakeLink.emit('onWalkieTalkieGuestJoined', 'g1', '10.0.0.50', 'Paired'));
    await waitFor(() => expect(fakeLink.mock('kickWalkieTalkieGuest')).toHaveBeenCalledWith('g1'));
    act(() => fakeLink.emit('onWalkieTalkieGuestPinPending', 'g2', '1', '10.0.0.51'));
    await user.click(screen.getByRole('button', { name: 'Accept' }));
    expect(fakeLink.mock('rejectWalkieTalkieGuest')).toHaveBeenCalledWith('g2');
    expect(screen.getByRole('alert')).toHaveTextContent('The session is full');
  });

  it('shows a toast when the session does not close cleanly', async () => {
    const user = userEvent.setup();
    const toastError = vi.spyOn(toast, 'error');
    fakeLink.mock('stopWalkieTalkieGuestListener').mockRejectedValueOnce(new Error('stuck'));
    renderTab();
    await startHosting(user);
    await user.click(screen.getByRole('button', { name: 'End Session' }));
    await waitFor(() => expect(toastError).toHaveBeenCalledWith('The session did not close cleanly: stuck'));
  });

  it('ignores signals it does not know, or that do not fit the session', async () => {
    const user = userEvent.setup();
    renderTab();
    expect(() => signal('p1', 'toString', {})).not.toThrow();
    signal('p1', 'session-query', {});
    signal('p1', 'session-info', {});
    signal('p1', 'leave', { sessionId: 's-1' });
    signal('p1', 'rtc-answer', { sdp: { type: 'answer', sdp: 'a' } });
    expect(sent('p1', 'session-info')).toHaveLength(0);
    expect(screen.queryByText(/has an active session/)).not.toBeInTheDocument();

    signal('p1', 'session-info', { sessionId: 's-1', name: 'Pixel' });
    await user.click(screen.getByRole('button', { name: 'Join' }));
    signal('p1', 'join-accepted', { sessionId: 's-1' });
    signal('p1', 'join-accepted', { sessionId: 'other', sdp: { type: 'offer', sdp: 'x' } });
    expect(FakePeerConnection.instances).toHaveLength(0);
    signal('p1', 'join-accepted', { sessionId: 's-1', sdp: { type: 'offer', sdp: 'x' }, members: [{ deviceId: 'p2', name: 'Laptop' }] });
    await waitFor(() => expect(sent('p1', 'rtc-answer')).toHaveLength(1));
    signal('p1', 'member-joined', { sessionId: 's-1', deviceId: 'p2', name: 'Laptop again' });
    signal('p1', 'member-joined', { sessionId: 's-1' });
    signal('p1', 'member-left', { sessionId: 'other', deviceId: 'p2' });
    signal('p1', 'rtc-ice', {});
    signal('p1', 'session-ended', { sessionId: 'other' });
    expect(screen.getByText('Laptop')).toBeInTheDocument();
    expect(screen.queryByText('Laptop again')).not.toBeInTheDocument();
    expect(FakePeerConnection.instances[0].addIceCandidate).not.toHaveBeenCalled();
  });
});

describe('WalkieTalkieTab joining by QR code', () => {
  it('joins the scanned address as a guest', async () => {
    const user = userEvent.setup();
    renderTab();
    await user.click(screen.getByRole('button', { name: 'Scan QR code' }));
    await user.click(screen.getByRole('button', { name: 'Decoded' }));
    expect(screen.queryByRole('button', { name: 'Decoded' })).not.toBeInTheDocument();
    await waitFor(() => expect(fakeLink.mock('joinWalkieTalkieGuest')).toHaveBeenCalledWith('10.0.0.90'));
  });
});

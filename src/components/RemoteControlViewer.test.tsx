// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { fakeLink } from '../test/fakeLink';
import { installPointerEvents } from '../test/pointerEvents';
import { handleHardwareBack } from '../utils/backNav';
import type { RemoteControlSignal } from '../types/link';

const platform = vi.hoisted(() => ({ android: false }));
vi.mock('../utils/platform', () => ({
  get IS_ANDROID() {
    return platform.android;
  },
  IS_TV: false,
}));

const appWindow = vi.hoisted(() => ({
  isMaximized: vi.fn(() => Promise.resolve(true)),
  unmaximize: vi.fn(() => Promise.resolve()),
  maximize: vi.fn(() => Promise.resolve()),
  setFullscreen: vi.fn((_on: boolean) => Promise.resolve()),
}));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => appWindow }));

import RemoteControlViewer from './RemoteControlViewer';

installPointerEvents();

/** A stand-in for the browser's WebRTC peer, recording what the viewer does with it. */
class FakePeer {
  static last: FakePeer | null = null;
  onicecandidate: ((e: { candidate: { candidate: string; sdpMid: string; sdpMLineIndex: number } | null }) => void) | null = null;
  ontrack: ((e: { receiver: object; streams: MediaStream[]; track: { kind: string } }) => void) | null = null;
  setRemoteDescription = vi.fn(() => Promise.resolve());
  createAnswer = vi.fn(() => Promise.resolve({ type: 'answer', sdp: 'answer-sdp' }));
  setLocalDescription = vi.fn(() => Promise.resolve());
  addIceCandidate = vi.fn(() => Promise.resolve());
  setConfiguration = vi.fn();
  close = vi.fn();
  constructor() {
    FakePeer.last = this;
  }
}

beforeEach(() => {
  platform.android = false;
  FakePeer.last = null;
  vi.stubGlobal('RTCPeerConnection', FakePeer);
  vi.stubGlobal('RTCSessionDescription', class { constructor(readonly init: object) {} });
  vi.stubGlobal('RTCIceCandidate', class { constructor(readonly init: object) {} });
  HTMLMediaElement.prototype.play = vi.fn(() => Promise.resolve());
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const signals = () => fakeLink.mock('sendRemoteControlSignal').mock.calls.map((c) => c[1]);
const inputs = () => fakeLink.mock('sendRemoteControlInput').mock.calls.map((c) => c[1]);
const signal = (body: RemoteControlSignal, from = 'pc') => act(() => fakeLink.emit('onRemoteControlSignal', from, body));
const bubble = () => screen.getByRole('button', { name: /^Session controls/ });

function video(): HTMLVideoElement {
  const el = document.querySelector('video');
  if (!el) throw new Error('no video');
  return el;
}

/** Gives the video a 2:1 frame in a 1000x1000 box, so it is letterboxed top and bottom (y 250..750). */
function sizeVideo() {
  const el = video();
  Object.defineProperty(el, 'videoWidth', { value: 1000, configurable: true });
  Object.defineProperty(el, 'videoHeight', { value: 500, configurable: true });
  el.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 1000, right: 1000, bottom: 1000, x: 0, y: 0, toJSON: () => ({}) });
}

function connect() {
  act(() => {
    FakePeer.last?.ontrack?.({ receiver: {}, streams: [{} as MediaStream], track: { kind: 'video' } });
  });
}

describe('RemoteControlViewer signalling', () => {
  it('asks the host to share with this screen size and waits for permission', () => {
    render(<RemoteControlViewer deviceId="pc" deviceName="Desk" onClose={vi.fn()} />);
    expect(signals()[0]).toMatchObject({ type: 'request', viewport: { width: expect.any(Number), height: expect.any(Number) } });
    expect(screen.getByText('Connecting Stream...')).toBeInTheDocument();
    expect(screen.getByText('Waiting for screen capture permission on Desk')).toBeInTheDocument();
    expect(bubble()).toHaveAccessibleName('Session controls (Connecting)');
  });

  it('asks for the second screen when extending', () => {
    render(<RemoteControlViewer deviceId="pc" deviceName="Desk" secondScreen onClose={vi.fn()} />);
    expect(signals()[0]).toMatchObject({ type: 'request', display: 'extended' });
  });

  it('repeats the request until a frame arrives and gives up after 45 s', () => {
    vi.useFakeTimers();
    render(<RemoteControlViewer deviceId="pc" deviceName="Desk" onClose={vi.fn()} />);
    act(() => {
      vi.advanceTimersByTime(8000);
    });
    expect(signals().filter((s) => s.type === 'request')).toHaveLength(3);
    act(() => {
      vi.advanceTimersByTime(40000);
    });
    expect(screen.getByText('The device did not respond. Open Link on it and try again.')).toBeInTheDocument();
    expect(screen.getByText('Disconnected')).toBeInTheDocument();
  });

  it('answers an offer, relays candidates both ways and shows the stream once a track arrives', async () => {
    render(<RemoteControlViewer deviceId="pc" deviceName="Desk" onClose={vi.fn()} />);
    const peer = FakePeer.last;
    if (!peer) throw new Error('no peer');
    signal({ type: 'webrtc_offer', sdp: 'offer-sdp' });
    await vi.waitFor(() => expect(signals()).toContainEqual({ type: 'webrtc_answer', sdp: 'answer-sdp' }));
    expect(peer.setRemoteDescription).toHaveBeenCalled();
    signal({ type: 'webrtc_candidate', candidate: { candidate: 'c1', sdpMid: '0', sdpMLineIndex: 0 } });
    expect(peer.addIceCandidate).toHaveBeenCalled();
    act(() => peer.onicecandidate?.({ candidate: { candidate: 'mine', sdpMid: '0', sdpMLineIndex: 0 } }));
    expect(signals()).toContainEqual({ type: 'webrtc_candidate', candidate: { candidate: 'mine', sdpMid: '0', sdpMLineIndex: 0 } });
    // Signals from another device are ignored.
    signal({ type: 'denied' }, 'someone-else');
    connect();
    expect(screen.queryByText('Connecting Stream...')).not.toBeInTheDocument();
    expect(bubble()).toHaveAccessibleName('Session controls (Connected)');
  });

  it('asks STUN only when the host offers a public address (a session over the internet)', async () => {
    render(<RemoteControlViewer deviceId="pc" deviceName="Desk" onClose={vi.fn()} />);
    const peer = FakePeer.last;
    if (!peer) throw new Error('no peer');
    signal({ type: 'webrtc_offer', sdp: 'a=candidate:1 1 udp 2130706431 192.168.1.5 50000 typ host' });
    await vi.waitFor(() => expect(peer.setLocalDescription).toHaveBeenCalledTimes(1));
    expect(peer.setConfiguration).not.toHaveBeenCalled();
    signal({ type: 'webrtc_offer', sdp: 'a=candidate:2 1 udp 1694498815 203.0.113.9 50000 typ srflx raddr 0.0.0.0' });
    await vi.waitFor(() => expect(peer.setConfiguration).toHaveBeenCalledWith({ iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }] }));
  });

  it('turns the sound on when an audio track arrives', async () => {
    render(<RemoteControlViewer deviceId="pc" deviceName="Desk" onClose={vi.fn()} />);
    act(() => {
      FakePeer.last?.ontrack?.({ receiver: {}, streams: [{} as MediaStream], track: { kind: 'audio' } });
    });
    expect(video().muted).toBe(false);
  });

  it('explains a refusal or a missing second screen and stops asking', () => {
    vi.useFakeTimers();
    render(<RemoteControlViewer deviceId="pc" deviceName="Desk" onClose={vi.fn()} />);
    signal({ type: 'denied' });
    expect(screen.getByText('Screen capture permission was denied on the host.')).toBeInTheDocument();
    const before = signals().length;
    act(() => {
      vi.advanceTimersByTime(10000);
    });
    expect(signals()).toHaveLength(before);
    signal({ type: 'no_second_screen' });
    expect(screen.getByText(/no second screen is available/)).toBeInTheDocument();
  });

  it('ends the session when the host stops, kicks or removes this viewer', () => {
    const onEnd = vi.fn();
    render(<RemoteControlViewer deviceId="pc" deviceName="Desk" onClose={vi.fn()} onEndSession={onEnd} />);
    signal({ type: 'kicked' });
    expect(screen.getByText('Removed by host')).toBeInTheDocument();
    signal({ type: 'stop' });
    signal({ type: 'ended' });
    expect(onEnd).toHaveBeenCalledTimes(3);
  });

  it('reconnects when the host stops sharing or drops off, and asks again when it is back', () => {
    const { rerender } = render(<RemoteControlViewer deviceId="pc" deviceName="Desk" hostConnected onClose={vi.fn()} />);
    connect();
    signal({ type: 'stopped' });
    expect(screen.getByRole('status')).toHaveTextContent('Desk disconnected — waiting to reconnect…');
    connect();
    rerender(<RemoteControlViewer deviceId="pc" deviceName="Desk" hostConnected={false} onClose={vi.fn()} />);
    expect(bubble()).toHaveAccessibleName('Session controls (Reconnecting)');
    const before = signals().length;
    rerender(<RemoteControlViewer deviceId="pc" deviceName="Desk" hostConnected onClose={vi.fn()} />);
    expect(signals().length).toBeGreaterThan(before);
    expect(bubble()).toHaveAccessibleName('Session controls (Connecting)');
  });

  it('waits for a tap to turn the sound on when the browser refuses to play it unasked', async () => {
    const play = vi.fn().mockRejectedValueOnce(new Error('needs a gesture')).mockResolvedValue(undefined);
    HTMLMediaElement.prototype.play = play;
    render(<RemoteControlViewer deviceId="pc" deviceName="Desk" onClose={vi.fn()} />);
    act(() => {
      FakePeer.last?.ontrack?.({ receiver: {}, streams: [{} as MediaStream], track: { kind: 'audio' } });
    });
    await vi.waitFor(() => expect(video().muted).toBe(true));
    fireEvent.pointerDown(window);
    expect(video().muted).toBe(false);
  });

  it('still shows the viewer when WebRTC is unavailable, and reports a bad candidate', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('RTCPeerConnection', class { constructor() { throw new Error('no WebRTC'); } });
    const { unmount } = render(<RemoteControlViewer deviceId="pc" deviceName="Desk" onClose={vi.fn()} />);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('WebRTC initialization failed'), expect.any(Error));
    expect(bubble()).toBeInTheDocument();
    unmount();

    vi.stubGlobal('RTCPeerConnection', FakePeer);
    render(<RemoteControlViewer deviceId="pc" deviceName="Desk" onClose={vi.fn()} />);
    FakePeer.last?.addIceCandidate.mockRejectedValueOnce(new Error('bad candidate'));
    signal({ type: 'webrtc_candidate', candidate: { candidate: 'c1', sdpMid: '0', sdpMLineIndex: 0 } });
    await vi.waitFor(() => expect(warn).toHaveBeenCalledWith(expect.stringContaining('ICE Candidate'), expect.any(Error)));
    warn.mockRestore();
  });

  it('restarts a stream whose video stops advancing', () => {
    vi.useFakeTimers();
    render(<RemoteControlViewer deviceId="pc" deviceName="Desk" onClose={vi.fn()} />);
    connect();
    act(() => {
      vi.advanceTimersByTime(10000);
    });
    expect(bubble()).toHaveAccessibleName('Session controls (Reconnecting)');
  });
});

describe('RemoteControlViewer input', () => {
  it('maps a tap into the letterboxed frame and ignores taps on the bars', () => {
    render(<RemoteControlViewer deviceId="pc" deviceName="Desk" onClose={vi.fn()} />);
    sizeVideo();
    fireEvent.pointerDown(video(), { clientX: 500, clientY: 500 });
    fireEvent.pointerUp(video(), { clientX: 500, clientY: 500 });
    expect(inputs()).toEqual([{ action: 'tap', x: 0.5, y: 0.5, button: 'left' }]);
    fireEvent.pointerDown(video(), { clientX: 500, clientY: 100 });
    fireEvent.pointerUp(video(), { clientX: 500, clientY: 100 });
    expect(inputs()).toHaveLength(1);
    fireEvent.pointerDown(video(), { clientX: 250, clientY: 375 });
    fireEvent.pointerUp(video(), { clientX: 250, clientY: 375, button: 2 });
    expect(inputs()[1]).toEqual({ action: 'tap', x: 0.25, y: 0.25, button: 'right' });
  });

  it('scrolls live while dragging on a PC host', () => {
    render(<RemoteControlViewer deviceId="pc" deviceName="Desk" hostDeviceType="desktop" onClose={vi.fn()} />);
    sizeVideo();
    fireEvent.pointerDown(video(), { clientX: 500, clientY: 500 });
    fireEvent.pointerMove(video(), { clientX: 500, clientY: 600 });
    expect(inputs()[0]).toMatchObject({ action: 'scroll', startY: 0.5, endY: 0.7 });
    fireEvent.pointerUp(video(), { clientX: 500, clientY: 650 });
    expect(inputs()[1]).toMatchObject({ action: 'scroll', startY: 0.7, endY: 0.8 });
    expect(inputs()).toHaveLength(2);
    fireEvent.pointerDown(video(), { clientX: 500, clientY: 500 });
    fireEvent.pointerCancel(video());
    fireEvent.pointerUp(video(), { clientX: 500, clientY: 500 });
    expect(inputs()).toHaveLength(2);
  });

  it('sends one swipe when the finger lifts on a phone host, and scrolls with the wheel', () => {
    render(<RemoteControlViewer deviceId="ph" deviceName="Phone" hostDeviceType="phone" onClose={vi.fn()} />);
    sizeVideo();
    fireEvent.pointerDown(video(), { clientX: 500, clientY: 600 });
    fireEvent.pointerMove(video(), { clientX: 500, clientY: 400 });
    expect(inputs()).toHaveLength(0);
    fireEvent.pointerUp(video(), { clientX: 500, clientY: 400 });
    expect(inputs()[0]).toMatchObject({ action: 'scroll', startY: 0.7, endY: 0.3 });
    fireEvent.wheel(video(), { clientX: 500, clientY: 500, deltaY: 100 });
    expect(inputs()[1]).toMatchObject({ action: 'scroll', startY: 0.5, endY: 0.35, duration: 100 });
  });

  it('sends hardware keys and printable characters', () => {
    const { container } = render(<RemoteControlViewer deviceId="pc" deviceName="Desk" onClose={vi.fn()} />);
    const root = container.firstElementChild as HTMLElement;
    for (const key of ['Backspace', 'Enter', 'Escape', 'a', 'Shift']) fireEvent.keyDown(root, { key });
    fireEvent.keyDown(root, { key: 'c', ctrlKey: true });
    expect(inputs()).toEqual([
      { action: 'key', key: 'BACKSPACE' },
      { action: 'key', key: 'ENTER' },
      { action: 'key', key: 'BACK' },
      { action: 'text', text: 'a' },
    ]);
  });
});

describe('RemoteControlViewer session menu', () => {
  it('opens from the bubble with a tap or Enter, and offers minimise and end', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onEnd = vi.fn();
    render(<RemoteControlViewer deviceId="pc" deviceName="Desk" onClose={onClose} onEndSession={onEnd} />);
    fireEvent.pointerDown(bubble(), { clientX: 10, clientY: 10, pointerId: 1 });
    fireEvent.pointerUp(bubble(), { clientX: 10, clientY: 10, pointerId: 1 });
    expect(bubble()).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('group', { name: 'Session controls' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Minimize viewer' }));
    expect(onClose).toHaveBeenCalled();
    bubble().focus();
    await user.keyboard('{Enter}');
    await user.click(screen.getByRole('button', { name: 'End remote session' }));
    expect(signals()).toContainEqual({ type: 'stop' });
    expect(onEnd).toHaveBeenCalled();
  });

  it('closes the menu when the video is pressed, without sending a tap', async () => {
    const user = userEvent.setup();
    render(<RemoteControlViewer deviceId="pc" deviceName="Desk" onClose={vi.fn()} />);
    sizeVideo();
    bubble().focus();
    await user.keyboard('{Enter}');
    fireEvent.pointerDown(video(), { clientX: 500, clientY: 500 });
    fireEvent.pointerUp(video(), { clientX: 500, clientY: 500 });
    expect(bubble()).toHaveAttribute('aria-expanded', 'false');
    expect(inputs()).toHaveLength(0);
  });

  it('closes the menu with Escape and moves the bubble when dragged', async () => {
    const user = userEvent.setup();
    render(<RemoteControlViewer deviceId="pc" deviceName="Desk" onClose={vi.fn()} />);
    bubble().focus();
    await user.keyboard(' ');
    expect(bubble()).toHaveAttribute('aria-expanded', 'true');
    await user.keyboard('{Escape}');
    expect(bubble()).toHaveAttribute('aria-expanded', 'false');
    fireEvent.pointerDown(bubble(), { clientX: 10, clientY: 10, pointerId: 1 });
    fireEvent.pointerMove(bubble(), { clientX: 10, clientY: 200, pointerId: 1 });
    fireEvent.pointerUp(bubble(), { clientX: 10, clientY: 200, pointerId: 1 });
    // A drag is not a tap: the menu stays closed.
    expect(bubble()).toHaveAttribute('aria-expanded', 'false');
  });

  it('gives a phone host its navigation keys and names the end button for extending', async () => {
    const user = userEvent.setup();
    render(<RemoteControlViewer deviceId="ph" deviceName="Phone" hostDeviceType="phone" secondScreen onClose={vi.fn()} />);
    bubble().focus();
    await user.keyboard('{Enter}');
    for (const name of ['Back', 'Home', 'Recent apps', 'Lock screen']) await user.click(screen.getByRole('button', { name }));
    expect(inputs().map((i) => i.key)).toEqual(['BACK', 'HOME', 'RECENTS', 'LOCK']);
    expect(screen.getByRole('button', { name: 'End Extend Screen' })).toBeInTheDocument();
  });

  it('puts the app window into full screen from the menu and with F11, restoring it afterwards', async () => {
    const user = userEvent.setup();
    const { container, unmount } = render(<RemoteControlViewer deviceId="pc" deviceName="Desk" onClose={vi.fn()} />);
    bubble().focus();
    await user.keyboard('{Enter}');
    await user.click(screen.getByRole('button', { name: 'Full screen' }));
    await vi.waitFor(() => expect(appWindow.setFullscreen).toHaveBeenCalledWith(true));
    expect(appWindow.unmaximize).toHaveBeenCalled();
    await vi.waitFor(() => expect(document.documentElement).toHaveClass('link-fullscreen'));
    fireEvent.keyDown(container.firstElementChild as HTMLElement, { key: 'F11' });
    await vi.waitFor(() => expect(appWindow.setFullscreen).toHaveBeenLastCalledWith(false));
    await vi.waitFor(() => expect(appWindow.maximize).toHaveBeenCalled());
    fireEvent.keyDown(container.firstElementChild as HTMLElement, { key: 'F11' });
    await vi.waitFor(() => expect(document.documentElement).toHaveClass('link-fullscreen'));
    unmount();
    await vi.waitFor(() => expect(document.documentElement).not.toHaveClass('link-fullscreen'));
  });
});

describe('RemoteControlViewer on a phone', () => {
  beforeEach(() => {
    platform.android = true;
  });

  it('goes immersive, claims the edges and asks for a second Back to end the session', () => {
    const onEnd = vi.fn();
    const { unmount } = render(<RemoteControlViewer deviceId="pc" deviceName="Desk" onClose={vi.fn()} onEndSession={onEnd} />);
    expect(fakeLink.mock('setImmersiveMode')).toHaveBeenCalledWith(true);
    expect(fakeLink.mock('setSystemGestureExclusion')).toHaveBeenCalledWith(true);
    act(() => {
      handleHardwareBack();
    });
    expect(screen.getByText('Swipe back again to end the session')).toBeInTheDocument();
    expect(onEnd).not.toHaveBeenCalled();
    act(() => {
      handleHardwareBack();
    });
    expect(onEnd).toHaveBeenCalled();
    unmount();
    expect(fakeLink.mock('setSystemGestureExclusion')).toHaveBeenLastCalledWith(false);
  });

  it('lays a desktop host out sideways, maps taps through the rotation and can switch to portrait', async () => {
    const user = userEvent.setup();
    Object.defineProperty(window, 'innerWidth', { value: 500, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 1000, configurable: true });
    const { container } = render(<RemoteControlViewer deviceId="pc" deviceName="Desk" hostDeviceType="desktop" onClose={vi.fn()} />);
    expect(container.firstElementChild).toHaveClass('landscape-overlay');
    const el = video();
    Object.defineProperty(el, 'videoWidth', { value: 1000, configurable: true });
    Object.defineProperty(el, 'videoHeight', { value: 500, configurable: true });
    // Rotated box is 1000 x 500 (the screen's height by its width); at 90 degrees local x = clientY.
    fireEvent.pointerDown(el, { clientX: 250, clientY: 500 });
    fireEvent.pointerUp(el, { clientX: 250, clientY: 500 });
    expect(inputs()[0]).toEqual({ action: 'tap', x: 0.5, y: 0.5, button: 'left' });

    bubble().focus();
    await user.keyboard('{Enter}');
    await user.click(screen.getByRole('button', { name: 'Show keyboard' }));
    const soft = container.querySelector('input') as HTMLInputElement;
    expect(soft).toHaveFocus();
    fireEvent.change(soft, { target: { value: 'hi' } });
    fireEvent.keyDown(soft, { key: 'Backspace' });
    fireEvent.keyDown(soft, { key: 'Enter' });
    expect(inputs().slice(1)).toEqual([
      { action: 'text', text: 'hi' },
      { action: 'key', key: 'BACKSPACE' },
      { action: 'key', key: 'ENTER' },
    ]);
    bubble().focus();
    await user.keyboard('{Enter}');
    await user.click(screen.getByRole('button', { name: 'Portrait view' }));
    expect(container.firstElementChild).not.toHaveClass('landscape-overlay');
  });

  it('follows the frame shape until the user picks a layout, and hides the keyboard again', async () => {
    const user = userEvent.setup();
    const { container } = render(<RemoteControlViewer deviceId="pc" deviceName="Desk" hostDeviceType="desktop" onClose={vi.fn()} />);
    expect(container.firstElementChild).toHaveClass('landscape-overlay');
    // A portrait monitor: the first frame turns the view upright.
    const el = video();
    Object.defineProperty(el, 'videoWidth', { value: 500, configurable: true });
    Object.defineProperty(el, 'videoHeight', { value: 1000, configurable: true });
    fireEvent.loadedMetadata(el);
    expect(container.firstElementChild).not.toHaveClass('landscape-overlay');

    bubble().focus();
    await user.keyboard('{Enter}');
    await user.click(screen.getByRole('button', { name: 'Landscape view' }));
    expect(container.firstElementChild).toHaveClass('landscape-overlay');

    bubble().focus();
    await user.keyboard('{Enter}');
    await user.click(screen.getByRole('button', { name: 'Show keyboard' }));
    const soft = screen.getByLabelText('Text to type on the device');
    expect(soft).toHaveFocus();
    // A tap on the bubble opens the menu without taking focus from the keyboard field.
    fireEvent.pointerDown(bubble(), { clientX: 10, clientY: 10, pointerId: 1 });
    fireEvent.pointerUp(bubble(), { clientX: 10, clientY: 10, pointerId: 1 });
    fireEvent.click(screen.getByRole('button', { name: 'Hide keyboard' }));
    expect(soft).not.toHaveFocus();
  });

  it('raises the keyboard while a text field on the PC has focus, and lowers it after', () => {
    platform.android = true;
    render(<RemoteControlViewer deviceId="pc" deviceName="Desk" hostDeviceType="desktop" onClose={vi.fn()} />);
    const soft = screen.getByLabelText('Text to type on the device');
    signal({ type: 'textFocus', focused: true });
    expect(soft).toHaveFocus();
    // Another device's focus is not this session's.
    signal({ type: 'textFocus', focused: false }, 'other');
    expect(soft).toHaveFocus();
    signal({ type: 'textFocus', focused: false });
    expect(soft).not.toHaveFocus();
  });
});

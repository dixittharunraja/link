// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { fakeLink } from '../../test/fakeLink';
import { handleHardwareBack } from '../../utils/backNav';
import { getToasts, dismissToast } from '../../utils/toast';
import { initialStreamState, outgoingSignal, streamReducer } from './streamState';
import { boxPointToFrame, rotatedBoxPoint } from './frameMapping';
import { bubblePosition, bubbleReducer, initialBubbleState, menuPosition } from './useSessionBubble';
import { endGuestSafely } from './endGuestSafely';
import { EXIT_WINDOW_MS, usePhoneViewerChrome } from './usePhoneViewerChrome';
import { SessionHostQr } from '../SessionHostQr';
import RemoteControlGuestTab from '../RemoteControlGuestTab';
import ExtendScreenTab from '../ExtendScreenTab';

vi.mock('qrcode', () => ({ default: { toDataURL: () => Promise.resolve('data:image/png;base64,QR') } }));

const identity = { deviceId: 'me', deviceName: 'My PC', ipAddress: '192.168.1.20', ipAddresses: ['192.168.1.20'] };

afterEach(() => {
  getToasts().forEach((item) => dismissToast(item.id));
  vi.useRealTimers();
});

describe('streamReducer', () => {
  it('moves through the connection states and keeps the restart count', () => {
    const restarted = streamReducer(initialStreamState, { type: 'restart' });
    expect(restarted).toEqual({ connection: 'reconnecting', error: null, attempt: 1 });
    const live = streamReducer(restarted, { type: 'connected' });
    expect(live.connection).toBe('connected');
    // Another track on a live stream changes nothing.
    expect(streamReducer(live, { type: 'connected' })).toBe(live);
    const failed = streamReducer(live, { type: 'failed', error: 'remote.view.denied' });
    expect(failed).toEqual({ connection: 'disconnected', error: 'remote.view.denied', attempt: 1 });
    expect(streamReducer(failed, { type: 'hostLost' }).connection).toBe('reconnecting');
    expect(streamReducer(failed, { type: 'hostBack' })).toEqual({ connection: 'connecting', error: null, attempt: 1 });
  });
});

describe('outgoingSignal', () => {
  const screenSize = { width: 400, height: 800, ratio: 2.5 };

  it('adds the screen size, and the second screen when extending, to a request only', () => {
    expect(outgoingSignal({ type: 'request' }, false, screenSize)).toEqual({ type: 'request', viewport: { width: 1000, height: 2000 } });
    expect(outgoingSignal({ type: 'request' }, true, screenSize)).toMatchObject({ display: 'extended' });
    expect(outgoingSignal({ type: 'stop' }, true, screenSize)).toEqual({ type: 'stop' });
  });
});

describe('frame mapping', () => {
  const viewport = { w: 500, h: 1000 };

  it('undoes the page rotation for either landscape side', () => {
    expect(rotatedBoxPoint(100, 300, viewport, 'landscape-primary')).toEqual({ x: 300, y: 400, boxW: 1000, boxH: 500 });
    expect(rotatedBoxPoint(100, 300, viewport, 'landscape-secondary')).toEqual({ x: 700, y: 100, boxW: 1000, boxH: 500 });
  });

  it('maps into a pillarboxed frame and ignores the bars and an unsized video', () => {
    // A 1:1 frame in a 1000x500 box is drawn 500 wide from x 250.
    expect(boxPointToFrame({ x: 500, y: 250, boxW: 1000, boxH: 500 }, 100, 100)).toEqual({ x: 0.5, y: 0.5 });
    expect(boxPointToFrame({ x: 100, y: 250, boxW: 1000, boxH: 500 }, 100, 100)).toBeNull();
    expect(boxPointToFrame({ x: 500, y: 250, boxW: 1000, boxH: 500 }, 0, 100)).toBeNull();
  });
});

describe('session bubble placement', () => {
  it('starts top-right, keeps a dragged bubble inside the container and flips the menu near the edges', () => {
    expect(bubblePosition(null, 800, 600)).toEqual({ x: 744, y: 16 });
    expect(bubblePosition({ x: -50, y: 9999 }, 800, 600)).toEqual({ x: 12, y: 546 });
    expect(menuPosition({ x: 100, y: 100 }, 800, 600)).toEqual({ x: 100, y: 150 });
    expect(menuPosition({ x: 700, y: 500 }, 800, 600)).toEqual({ x: 500, y: 300 });
  });

  it('opens, closes, drags and releases', () => {
    const open = bubbleReducer(initialBubbleState, { type: 'toggleMenu' });
    expect(open.menuOpen).toBe(true);
    const closed = bubbleReducer(open, { type: 'closeMenu' });
    expect(closed.menuOpen).toBe(false);
    expect(bubbleReducer(closed, { type: 'closeMenu' })).toBe(closed);
    const dragging = bubbleReducer(closed, { type: 'drag', pos: { x: 5, y: 6 } });
    expect(dragging).toMatchObject({ pos: { x: 5, y: 6 }, dragging: true });
    const released = bubbleReducer(dragging, { type: 'release' });
    expect(released.dragging).toBe(false);
    expect(bubbleReducer(released, { type: 'release' })).toBe(released);
  });
});

describe('usePhoneViewerChrome', () => {
  it('hides the exit hint again once the second Back did not come', () => {
    vi.useFakeTimers();
    const onExit = vi.fn();
    const { result } = renderHook(() => usePhoneViewerChrome(true, onExit));
    act(() => {
      handleHardwareBack();
    });
    expect(result.current).toBe(true);
    act(() => {
      vi.advanceTimersByTime(EXIT_WINDOW_MS + 1);
    });
    expect(result.current).toBe(false);
    // Too late for a double press: this is a new first press.
    act(() => {
      handleHardwareBack();
    });
    expect(onExit).not.toHaveBeenCalled();
  });

  it('does nothing on a computer', () => {
    renderHook(() => usePhoneViewerChrome(false, vi.fn()));
    expect(fakeLink.mock('setImmersiveMode')).not.toHaveBeenCalled();
  });
});

describe('endGuestSafely', () => {
  it('reports a failed end instead of leaving it unhandled', async () => {
    await endGuestSafely(() => Promise.reject(new Error('host gone')));
    expect(getToasts().map((item) => item.message)).toContain('Could not stop the session: host gone');
  });

  it('stays quiet when the end works', async () => {
    await endGuestSafely(() => Promise.resolve());
    expect(getToasts()).toHaveLength(0);
  });
});

describe('ending a guest from the guest tabs', () => {
  it('shows why a block failed on the Remote Control tab', async () => {
    const user = userEvent.setup();
    fakeLink.mock('getInputGuestStatus').mockResolvedValue({
      admittedGuests: [{ ip: '10.0.0.30', name: '', mode: 'remotecontrol' } as never],
    });
    fakeLink.mock('blockDevice').mockRejectedValue(new Error('not saved'));
    render(<RemoteControlGuestTab localIdentity={identity} isMobile={false} />);
    await user.click(await screen.findByRole('button', { name: 'Block Remote device' }));
    await waitFor(() => expect(getToasts().map((item) => item.message)).toContain('Could not stop the session: not saved'));
  });

  it('names a nameless extending device and shows why a kick failed', async () => {
    const user = userEvent.setup();
    fakeLink.mock('getInputGuestStatus').mockResolvedValue({
      admittedGuests: [{ ip: '10.0.0.40', name: '', mode: 'extendscreen' } as never],
    });
    fakeLink.mock('kickInputGuest').mockRejectedValue(new Error('timed out'));
    render(<ExtendScreenTab localIdentity={identity} isMobile={false} />);
    await user.click(await screen.findByRole('button', { name: 'Disconnect Extended Screen' }));
    await waitFor(() => expect(getToasts().map((item) => item.message)).toContain('Could not stop the session: timed out'));
  });
});

describe('SessionHostQr', () => {
  it('shows the QR code with the address, or a placeholder until it is drawn', () => {
    const { rerender } = render(<SessionHostQr qrDataUrl="data:image/png;base64,QR" ipAddress={null} altText="Host QR" subtitle="Scan me" />);
    expect(screen.getByRole('img', { name: 'Host QR' })).toHaveAttribute('src', 'data:image/png;base64,QR');
    expect(screen.getByText('unknown')).toBeInTheDocument();
    expect(screen.getByText('Scan me')).toBeInTheDocument();
    rerender(<SessionHostQr qrDataUrl={null} ipAddress="10.0.0.1" altText="Host QR" subtitle="Scan me" />);
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    // The address waits for the code, so the two are never shown apart.
    expect(screen.queryByText('10.0.0.1')).not.toBeInTheDocument();
  });
});

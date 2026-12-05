// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { fakeLink } from '../test/fakeLink';
import { handleHardwareBack } from '../utils/backNav';

const platform = vi.hoisted(() => ({ android: false }));
vi.mock('../utils/platform', () => ({
  get IS_ANDROID() {
    return platform.android;
  },
  IS_TV: false,
}));

import RemoteInputOverlay from './RemoteInputOverlay';
import { OpenerHarness, expectBackClosesTo, mockVisibleLayout } from './overlays/dialogTestUtils';
import { installPointerEvents } from '../test/pointerEvents';

installPointerEvents();

beforeEach(() => {
  platform.android = false;
});
afterEach(() => vi.useRealTimers());

const surface = () => screen.getByRole('application');
const hiddenInput = () => screen.getByRole('textbox', { name: 'Text to type on the device' });

function sizeSurface(el: HTMLElement) {
  el.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 100, right: 200, bottom: 100, x: 0, y: 0, toJSON: () => ({}) });
}

describe('RemoteInputOverlay (mouse mode)', () => {
  it('sends clicks from the buttons', async () => {
    const user = userEvent.setup();
    render(<RemoteInputOverlay deviceId="pc" onClose={vi.fn()} />);
    expect(screen.getByRole('dialog', { name: 'Remote Input' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Left click' }));
    await user.click(screen.getByRole('button', { name: 'Middle click' }));
    await user.click(screen.getByRole('button', { name: 'Right click' }));
    expect(fakeLink.mock('sendMouseClick').mock.calls).toEqual([
      ['pc', 'left'],
      ['pc', 'middle'],
      ['pc', 'right'],
    ]);
  });

  it('batches drags into scaled mouse moves and turns a tap into a left click', () => {
    vi.useFakeTimers();
    render(<RemoteInputOverlay deviceId="pc" onClose={vi.fn()} />);
    fireEvent.touchStart(surface(), { touches: [{ clientX: 10, clientY: 10 }] });
    fireEvent.touchMove(surface(), { touches: [{ clientX: 20, clientY: 15 }] });
    fireEvent.touchMove(surface(), { touches: [{ clientX: 30, clientY: 20 }] });
    act(() => {
      vi.advanceTimersByTime(20);
    });
    const move = fakeLink.mock('sendMouseMove');
    expect(move).toHaveBeenCalledTimes(1);
    expect(move.mock.lastCall?.[1]).toBeCloseTo(20 * 2.2);
    expect(move.mock.lastCall?.[2]).toBeCloseTo(10 * 2.2);
    fireEvent.touchEnd(surface(), { touches: [] });
    // Moved: no click.
    expect(fakeLink.mock('sendMouseClick')).not.toHaveBeenCalled();
    fireEvent.touchStart(surface(), { touches: [{ clientX: 50, clientY: 50 }] });
    fireEvent.touchEnd(surface(), { touches: [] });
    expect(fakeLink.mock('sendMouseClick')).toHaveBeenCalledWith('pc', 'left');
  });

  it('turns a two-finger tap into a right click and a two-finger drag into scrolling', () => {
    vi.useFakeTimers();
    render(<RemoteInputOverlay deviceId="pc" onClose={vi.fn()} />);
    const two = (y: number) => [
      { clientX: 10, clientY: y },
      { clientX: 30, clientY: y },
    ];
    fireEvent.touchStart(surface(), { touches: two(10) });
    fireEvent.touchEnd(surface(), { touches: [] });
    expect(fakeLink.mock('sendMouseClick')).toHaveBeenCalledWith('pc', 'right');
    fireEvent.touchStart(surface(), { touches: two(10) });
    fireEvent.touchMove(surface(), { touches: two(60) });
    act(() => {
      vi.advanceTimersByTime(20);
    });
    expect(fakeLink.mock('sendMouseScroll')).toHaveBeenCalledWith('pc', 0, 5);
  });

  it('starts a drag on press and hold, and on a double tap', () => {
    vi.useFakeTimers();
    render(<RemoteInputOverlay deviceId="pc" onClose={vi.fn()} />);
    const drag = fakeLink.mock('sendMouseDrag');
    fireEvent.touchStart(surface(), { touches: [{ clientX: 10, clientY: 10 }] });
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(drag).toHaveBeenLastCalledWith('pc', true);
    fireEvent.touchEnd(surface(), { touches: [] });
    expect(drag).toHaveBeenLastCalledWith('pc', false);

    fireEvent.touchStart(surface(), { touches: [{ clientX: 10, clientY: 10 }] });
    fireEvent.touchEnd(surface(), { touches: [] });
    act(() => {
      vi.advanceTimersByTime(100);
    });
    fireEvent.touchStart(surface(), { touches: [{ clientX: 10, clientY: 10 }] });
    expect(drag).toHaveBeenLastCalledWith('pc', true);
    fireEvent.touchEnd(surface(), { touches: [] });
    expect(drag).toHaveBeenLastCalledWith('pc', false);
  });

  it('types characters as negative key codes and maps editing keys and shortcuts', () => {
    render(<RemoteInputOverlay deviceId="pc" onClose={vi.fn()} />);
    fireEvent.change(hiddenInput(), { target: { value: 'Hi' } });
    const key = fakeLink.mock('sendSpecialKey');
    expect(key.mock.calls).toEqual([
      ['pc', -72],
      ['pc', -105],
    ]);
    key.mockClear();
    const presses: [string, { ctrlKey?: boolean; metaKey?: boolean }?][] = [
      ['a', { ctrlKey: true }],
      ['c', { metaKey: true }],
      ['v', { ctrlKey: true }],
      ['x', { ctrlKey: true }],
      ['Backspace'],
      ['Enter'],
      ['Escape'],
      ['ArrowLeft'],
      ['ArrowUp'],
      ['ArrowRight'],
      ['ArrowDown'],
      ['q'],
    ];
    for (const [k, mods] of presses) fireEvent.keyDown(hiddenInput(), { key: k, ...mods });
    expect(key.mock.calls.map((c) => c[1])).toEqual([40, 41, 42, 43, 1, 12, 14, 4, 5, 6, 7]);
  });

  it('toggles the soft keyboard and swallows the touch that dismisses it', async () => {
    const user = userEvent.setup();
    render(<RemoteInputOverlay deviceId="pc" onClose={vi.fn()} />);
    const kb = screen.getByRole('button', { name: 'Keyboard' });
    expect(kb).toHaveAttribute('aria-pressed', 'false');
    await user.click(kb);
    expect(kb).toHaveAttribute('aria-pressed', 'true');
    expect(hiddenInput()).toHaveFocus();
    fireEvent.touchStart(surface(), { touches: [{ clientX: 10, clientY: 10 }] });
    fireEvent.touchEnd(surface(), { touches: [] });
    expect(fakeLink.mock('sendMouseClick')).not.toHaveBeenCalled();
    expect(kb).toHaveAttribute('aria-pressed', 'false');
    await user.click(kb);
    await user.click(kb);
    expect(kb).toHaveAttribute('aria-pressed', 'false');
  });
});

describe('RemoteInputOverlay (pen mode)', () => {
  it('starts a digitizer session and sends absolute positions while drawing', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<RemoteInputOverlay deviceId="pc" onClose={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Pen (digitizer mode)' }));
    expect(fakeLink.mock('sendDigitizerSession')).toHaveBeenCalledWith('pc', 'start', 10000, 10000);
    const pen = screen.getByRole('application', { name: 'Drawing area: the pen goes where you touch' });
    sizeSurface(pen);
    fireEvent.pointerDown(pen, { clientX: 100, clientY: 25, pointerId: 1, pointerType: 'pen', pressure: 0.5 });
    fireEvent.pointerMove(pen, { clientX: 300, clientY: 50, pointerId: 1, pointerType: 'pen' });
    fireEvent.pointerUp(pen, { clientX: 300, clientY: 50, pointerId: 1 });
    const events = fakeLink.mock('sendDigitizerEvent').mock.calls.map((c) => c[1]);
    expect(events[0]).toMatchObject({ x: 5000, y: 2500, touching: true });
    expect(events[1]).toMatchObject({ x: 10000, y: 5000, touching: true });
    expect(events[2]).toMatchObject({ x: 10000, y: 5000, touching: false });
    // A move with the pen up is not sent.
    fireEvent.pointerMove(pen, { clientX: 10, clientY: 10, pointerId: 1 });
    expect(fakeLink.mock('sendDigitizerEvent')).toHaveBeenCalledTimes(3);

    await user.click(screen.getByRole('button', { name: 'Undo' }));
    await user.click(screen.getByRole('button', { name: 'Redo' }));
    expect(fakeLink.mock('sendDigitizerAction').mock.calls).toEqual([
      ['pc', 'undo'],
      ['pc', 'redo'],
    ]);
    await user.click(screen.getByRole('button', { name: /next screen/i }));
    expect(fakeLink.mock('cycleTargetDisplay')).toHaveBeenCalledWith('pc');
    unmount();
    expect(fakeLink.mock('sendDigitizerSession')).toHaveBeenLastCalledWith('pc', 'end', 10000, 10000);
  });

  it('rotates pen coordinates on a phone in landscape', async () => {
    platform.android = true;
    const user = userEvent.setup();
    render(<RemoteInputOverlay deviceId="pc" onClose={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Pen (digitizer mode)' }));
    const pen = screen.getByRole('application');
    sizeSurface(pen);
    fireEvent.pointerDown(pen, { clientX: 50, clientY: 25, pointerId: 1 });
    // At 90 degrees: x follows the surface's y, y runs against its x.
    expect(fakeLink.mock('sendDigitizerEvent').mock.lastCall?.[1]).toMatchObject({ x: 2500, y: 7500, tool: 'Mouse' });
    await user.click(screen.getByRole('button', { name: 'Switch to portrait' }));
    fireEvent.pointerDown(pen, { clientX: 50, clientY: 25, pointerId: 1 });
    expect(fakeLink.mock('sendDigitizerEvent').mock.lastCall?.[1]).toMatchObject({ x: 2500, y: 2500 });
    await user.click(screen.getByRole('button', { name: 'Mouse mode' }));
    expect(screen.getByRole('button', { name: 'Left click' })).toBeInTheDocument();
  });
});

describe('RemoteInputOverlay closing', () => {
  it('closes from the exit button, the back button, a kick or the guest session ending', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<RemoteInputOverlay deviceId="pc" onClose={onClose} />);
    await user.click(screen.getByRole('button', { name: 'Exit' }));
    expect(handleHardwareBack()).toBe(true);
    act(() => fakeLink.emit('onInputKicked', 'other'));
    act(() => fakeLink.emit('onInputKicked', 'pc'));
    act(() => fakeLink.emit('onInputGuestClosed', 'done'));
    expect(onClose).toHaveBeenCalledTimes(4);
  });
});

describe('RemoteInputOverlay keyboard and focus', () => {
  beforeEach(mockVisibleLayout);
  afterEach(() => vi.restoreAllMocks());

  const open = async (user: ReturnType<typeof userEvent.setup>) => {
    render(<OpenerHarness label="Open" render={(onClose) => <RemoteInputOverlay deviceId="pc" onClose={onClose} />} />);
    const opener = screen.getByRole('button', { name: 'Open' });
    await user.click(opener);
    return opener;
  };

  it('moves focus in, wraps Tab, and Escape on a control closes and returns focus', async () => {
    const user = userEvent.setup();
    const opener = await open(user);
    const dialog = screen.getByRole('dialog', { name: 'Remote Input' });
    const exit = screen.getByRole('button', { name: 'Exit' });
    expect(exit).toHaveFocus();
    await user.tab({ shift: true });
    expect(screen.getByRole('button', { name: 'Right click' })).toHaveFocus();
    await user.tab();
    expect(exit).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(dialog).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
  });

  it('forwards Escape typed in the keyboard field to the target instead of closing', async () => {
    const user = userEvent.setup();
    await open(user);
    act(() => hiddenInput().focus());
    await user.keyboard('{Escape}');
    expect(fakeLink.mock('sendSpecialKey')).toHaveBeenLastCalledWith('pc', 14);
    expect(screen.getByRole('dialog', { name: 'Remote Input' })).toBeInTheDocument();
  });

  it('closes on Android Back and returns focus to the opener', async () => {
    const user = userEvent.setup();
    const opener = await open(user);
    expectBackClosesTo(opener);
  });
});

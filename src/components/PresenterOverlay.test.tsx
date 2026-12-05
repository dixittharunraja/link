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

import PresenterOverlay from './PresenterOverlay';
import { OpenerHarness, expectBackClosesTo, mockVisibleLayout } from './overlays/dialogTestUtils';
import { toast } from '../utils/toast';

beforeEach(() => {
  platform.android = false;
  Object.defineProperty(window, 'innerWidth', { value: 1000, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: 2000, configurable: true });
});
afterEach(() => vi.useRealTimers());

const area = () => screen.getByRole('application', { name: 'Drag here to move the pointer' });

describe('PresenterOverlay', () => {
  it('is a labelled modal dialog whose buttons send slide keys', async () => {
    const user = userEvent.setup();
    render(<PresenterOverlay deviceId="pc" onClose={vi.fn()} />);
    expect(screen.getByRole('dialog', { name: 'Presenter' })).toHaveAttribute('aria-modal', 'true');
    await user.click(screen.getByRole('button', { name: /Next/ }));
    await user.click(screen.getByRole('button', { name: /Previous/ }));
    await user.click(screen.getByRole('button', { name: 'Fullscreen' }));
    await user.click(screen.getByRole('button', { name: 'Exit presentation' }));
    expect(fakeLink.mock('sendSpecialKey').mock.calls).toEqual([
      ['pc', 9],
      ['pc', 8],
      ['pc', 25],
      ['pc', 14],
    ]);
    await user.click(screen.getByRole('button', { name: 'Move the pointer to the next screen' }));
    expect(fakeLink.mock('cycleTargetDisplay')).toHaveBeenCalledWith('pc');
    // The view-mode toggle exists only on a phone.
    expect(screen.queryByRole('button', { name: /Switch to/ })).not.toBeInTheDocument();
  });

  it('turns drags into scaled pointer moves and keeps the dot alive while held', () => {
    vi.useFakeTimers();
    render(<PresenterOverlay deviceId="pc" onClose={vi.fn()} />);
    const move = fakeLink.mock('sendPresenterMove');
    fireEvent.touchStart(area(), { touches: [{ clientX: 100, clientY: 100 }] });
    expect(move).toHaveBeenLastCalledWith('pc', 0, 0);
    fireEvent.touchMove(area(), { touches: [{ clientX: 200, clientY: 300 }] });
    const [, dx, dy] = move.mock.lastCall ?? [];
    expect(dx).toBeCloseTo(0.1 * 3.0);
    expect(dy).toBeCloseTo(0.1 * 2.6);
    move.mockClear();
    act(() => {
      vi.advanceTimersByTime(600);
    });
    expect(move).toHaveBeenCalledTimes(3);
    fireEvent.touchEnd(area(), { touches: [] });
    move.mockClear();
    act(() => {
      vi.advanceTimersByTime(600);
    });
    expect(move).not.toHaveBeenCalled();
    // A move without a touch in progress is ignored.
    fireEvent.touchMove(area(), { touches: [{ clientX: 0, clientY: 0 }] });
    expect(move).not.toHaveBeenCalled();
  });

  it('uses a stronger vertical gain for a phone host', () => {
    render(<PresenterOverlay deviceId="ph" hostDeviceType="phone" onClose={vi.fn()} />);
    fireEvent.touchStart(area(), { touches: [{ clientX: 0, clientY: 0 }] });
    fireEvent.touchMove(area(), { touches: [{ clientX: 0, clientY: 200 }] });
    expect(fakeLink.mock('sendPresenterMove').mock.lastCall?.[2]).toBeCloseTo(0.1 * 5.5);
  });

  it('rotates touch axes on a phone in landscape and can switch to portrait', async () => {
    platform.android = true;
    const user = userEvent.setup();
    render(<PresenterOverlay deviceId="pc" onClose={vi.fn()} />);
    expect(screen.getByRole('dialog')).toHaveClass('landscape-overlay');
    expect(fakeLink.mock('setImmersiveMode')).toHaveBeenCalledWith(true);
    fireEvent.touchStart(area(), { touches: [{ clientX: 0, clientY: 0 }] });
    fireEvent.touchMove(area(), { touches: [{ clientX: 100, clientY: 0 }] });
    // At 90 degrees a raw +X drag is visual -Y.
    const [, dx, dy] = fakeLink.mock('sendPresenterMove').mock.lastCall ?? [];
    expect(dx).toBeCloseTo(0);
    expect(dy).toBeCloseTo(-0.1 * 2.6);
    await user.click(screen.getByRole('button', { name: 'Switch to portrait' }));
    expect(screen.getByRole('dialog')).not.toHaveClass('landscape-overlay');
    expect(screen.getByRole('button', { name: 'Switch to landscape' })).toBeInTheDocument();
  });

  it('stops and closes from the exit button and from the hardware back button', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const { unmount } = render(<PresenterOverlay deviceId="pc" onClose={onClose} />);
    await user.click(screen.getByRole('button', { name: 'Exit' }));
    expect(fakeLink.mock('sendPresenterStop')).toHaveBeenCalledWith('pc');
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(handleHardwareBack()).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(2);
    unmount();
    expect(handleHardwareBack()).toBe(false);
  });

  it('closes when the guest session ends or this device is kicked', () => {
    const onClose = vi.fn();
    render(<PresenterOverlay deviceId="pc" onClose={onClose} />);
    act(() => fakeLink.emit('onInputKicked', 'someone-else'));
    expect(onClose).not.toHaveBeenCalled();
    act(() => fakeLink.emit('onInputKicked', 'pc'));
    act(() => fakeLink.emit('onInputGuestClosed', 'bye'));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

describe('PresenterOverlay keyboard and focus', () => {
  beforeEach(mockVisibleLayout);
  afterEach(() => vi.restoreAllMocks());

  const open = async (user: ReturnType<typeof userEvent.setup>) => {
    render(<OpenerHarness label="Open" render={(onClose) => <PresenterOverlay deviceId="pc" onClose={onClose} />} />);
    const opener = screen.getByRole('button', { name: 'Open' });
    await user.click(opener);
    return opener;
  };

  it('starts on Next, keeps Tab inside, and Escape stops the pointer and returns focus', async () => {
    const user = userEvent.setup();
    const opener = await open(user);
    const next = screen.getByRole('button', { name: /Next/ });
    const exit = screen.getByRole('button', { name: 'Exit' });
    expect(next).toHaveFocus();
    await user.tab();
    expect(exit).toHaveFocus();
    await user.tab({ shift: true });
    expect(next).toHaveFocus();
    // Slide keys still go out while focus is trapped.
    await user.keyboard('{Enter}');
    expect(fakeLink.mock('sendSpecialKey')).toHaveBeenLastCalledWith('pc', 9);

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(fakeLink.mock('sendPresenterStop')).toHaveBeenCalledWith('pc');
    expect(opener).toHaveFocus();
  });

  it('closes on Android Back and returns focus to the opener', async () => {
    const user = userEvent.setup();
    const opener = await open(user);
    expectBackClosesTo(opener);
  });

  it('shows a failed slide key instead of dropping it silently', async () => {
    const user = userEvent.setup();
    const toastError = vi.spyOn(toast, 'error');
    fakeLink.mock('sendSpecialKey').mockRejectedValueOnce(new Error('offline'));
    await open(user);
    await user.click(screen.getByRole('button', { name: /Next/ }));
    await vi.waitFor(() => expect(toastError).toHaveBeenCalledWith(expect.stringContaining('offline')));
  });
});

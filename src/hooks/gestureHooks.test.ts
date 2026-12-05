// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type React from 'react';
import { fakeLink } from '../test/fakeLink';
import { useTouchpad } from './useTouchpad';
import { useLandscapeOrientation } from './useLandscapeOrientation';

type Point = [number, number];
const touchEvent = (...points: Point[]) =>
  ({
    preventDefault: () => {},
    touches: points.map(([clientX, clientY], identifier) => ({ clientX, clientY, identifier })),
  }) as unknown as React.TouchEvent;

describe('useTouchpad', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const setup = (sensitivity = 2, transformDelta?: (dx: number, dy: number) => { dx: number; dy: number }) =>
    renderHook(() => useTouchpad({ deviceId: 'pc', sensitivity, transformDelta }));

  it('batches one-finger movement into scaled cursor moves', () => {
    const { result } = setup(2, (dx, dy) => ({ dx: -dx, dy }));
    const h = result.current;
    h.handleTouchStart(touchEvent([0, 0]));
    h.handleTouchMove(touchEvent([10, 5]));
    h.handleTouchMove(touchEvent([20, 10]));
    vi.advanceTimersByTime(16);
    expect(fakeLink.mock('sendMouseMove')).toHaveBeenCalledWith('pc', -40, 20);
    vi.advanceTimersByTime(16);
    expect(fakeLink.mock('sendMouseMove')).toHaveBeenCalledTimes(1);
    h.handleTouchEnd(touchEvent());
    expect(fakeLink.mock('sendMouseClick')).not.toHaveBeenCalled();
  });

  it('turns a tap into a left click and a two-finger tap into a right click', () => {
    const { result } = setup();
    const h = result.current;
    h.handleTouchStart(touchEvent([5, 5]));
    vi.advanceTimersByTime(100);
    h.handleTouchEnd(touchEvent());
    expect(fakeLink.mock('sendMouseClick')).toHaveBeenLastCalledWith('pc', 'left');

    vi.advanceTimersByTime(1000);
    h.handleTouchStart(touchEvent([5, 5], [25, 5]));
    h.handleTouchEnd(touchEvent([25, 5]));
    h.handleTouchEnd(touchEvent());
    expect(fakeLink.mock('sendMouseClick')).toHaveBeenLastCalledWith('pc', 'right');
    expect(fakeLink.mock('sendMouseClick')).toHaveBeenCalledTimes(2);
  });

  it('does not click after a long touch', () => {
    const { result } = setup();
    result.current.handleTouchStart(touchEvent([5, 5]));
    result.current.handleTouchMove(touchEvent([6, 6]));
    vi.setSystemTime(10_350);
    result.current.handleTouchEnd(touchEvent());
    expect(fakeLink.mock('sendMouseClick')).not.toHaveBeenCalled();
  });

  it('scrolls with two fingers', () => {
    const { result } = setup();
    const h = result.current;
    h.handleTouchStart(touchEvent([0, 0], [20, 0]));
    h.handleTouchMove(touchEvent([0, 50], [20, 50]));
    vi.advanceTimersByTime(16);
    expect(fakeLink.mock('sendMouseScroll')).toHaveBeenCalledWith('pc', 0, 5);
    h.handleTouchEnd(touchEvent());
    expect(fakeLink.mock('sendMouseClick')).not.toHaveBeenCalled();
  });

  it('click-drags after a double tap', () => {
    const { result } = setup();
    const h = result.current;
    h.handleTouchStart(touchEvent([5, 5]));
    h.handleTouchEnd(touchEvent());
    vi.setSystemTime(10_200);
    h.handleTouchStart(touchEvent([5, 5]));
    expect(fakeLink.mock('sendMouseDrag')).toHaveBeenLastCalledWith('pc', true);
    h.handleTouchMove(touchEvent([50, 50]));
    h.handleTouchEnd(touchEvent());
    expect(fakeLink.mock('sendMouseDrag')).toHaveBeenLastCalledWith('pc', false);
  });

  it('click-drags after a press and hold, and releases on unmount', () => {
    const { result, unmount } = setup();
    result.current.handleTouchStart(touchEvent([5, 5]));
    vi.advanceTimersByTime(450);
    expect(fakeLink.mock('sendMouseDrag')).toHaveBeenLastCalledWith('pc', true);
    unmount();
    expect(fakeLink.mock('sendMouseDrag')).toHaveBeenLastCalledWith('pc', false);
  });

  it('ends a press-and-hold drag on lift', () => {
    const { result } = setup();
    result.current.handleTouchStart(touchEvent([5, 5]));
    vi.advanceTimersByTime(500);
    result.current.handleTouchEnd(touchEvent());
    expect(fakeLink.mock('sendMouseDrag').mock.calls).toEqual([['pc', true], ['pc', false]]);
    expect(fakeLink.mock('sendMouseClick')).not.toHaveBeenCalled();
  });

  it('sends nothing while disabled', () => {
    renderHook(() => useTouchpad({ deviceId: 'pc', sensitivity: 1, enabled: false }));
    vi.advanceTimersByTime(100);
    expect(fakeLink.mock('sendMouseMove')).not.toHaveBeenCalled();
  });
});

describe('useLandscapeOrientation', () => {
  const motion = (x: number, y = 0) => {
    const event = new Event('devicemotion') as DeviceMotionEvent;
    Object.defineProperty(event, 'accelerationIncludingGravity', { value: { x, y, z: 0 } });
    window.dispatchEvent(event);
  };

  it('defaults to 90 degrees, turns on immersive mode and maps touches', () => {
    const { result, unmount } = renderHook(() => useLandscapeOrientation());
    expect(result.current.angle).toBe(90);
    expect(result.current.className).toBe('landscape-overlay');
    expect(result.current.transformDelta(1, 2)).toEqual({ dx: 2, dy: -1 });
    expect(result.current.transformPoint(10, 20, 100, 200)).toEqual({ x: 80, y: 10 });
    expect(fakeLink.mock('setImmersiveMode')).toHaveBeenCalledWith(true);
    unmount();
    expect(fakeLink.mock('setImmersiveMode')).toHaveBeenLastCalledWith(false);
  });

  it('leaves touches alone in portrait', () => {
    const { result } = renderHook(() => useLandscapeOrientation(false));
    expect(result.current.className).toBe('');
    expect(result.current.transformDelta(1, 2)).toEqual({ dx: 1, dy: 2 });
    expect(result.current.transformPoint(10, 20, 100, 200)).toEqual({ x: 10, y: 20 });
  });

  it('flips to 270 only after several steady gravity readings, and back', () => {
    const { result } = renderHook(() => useLandscapeOrientation());
    act(() => {
      for (let i = 0; i < 4; i++) motion(-9);
    });
    expect(result.current.angle).toBe(90);
    act(() => motion(-9));
    expect(result.current.angle).toBe(270);
    expect(result.current.orientation).toBe('landscape-secondary');
    expect(result.current.className).toBe('landscape-overlay landscape-overlay-reverse');
    expect(result.current.transformDelta(1, 2)).toEqual({ dx: -2, dy: 1 });
    expect(result.current.transformPoint(10, 20, 100, 200)).toEqual({ x: 20, y: 190 });

    // An upright reading resets the count; readings without data are ignored.
    act(() => {
      motion(9);
      motion(9);
      motion(0, 9.8);
      const empty = new Event('devicemotion');
      window.dispatchEvent(empty);
      for (let i = 0; i < 4; i++) motion(9);
    });
    expect(result.current.angle).toBe(270);
    act(() => motion(9));
    expect(result.current.angle).toBe(90);
  });

  it('reads the Screen Orientation API', () => {
    const listeners: (() => void)[] = [];
    const orientation = {
      type: 'landscape-secondary',
      angle: 270,
      addEventListener: (_t: string, cb: () => void) => listeners.push(cb),
      removeEventListener: vi.fn(),
    };
    Object.defineProperty(window.screen, 'orientation', { value: orientation, configurable: true });
    try {
      const { result, unmount } = renderHook(() => useLandscapeOrientation());
      expect(result.current.angle).toBe(270);
      orientation.type = 'landscape-primary';
      orientation.angle = 90;
      act(() => listeners.forEach((cb) => cb()));
      expect(result.current.angle).toBe(90);
      unmount();
      expect(orientation.removeEventListener).toHaveBeenCalled();
    } finally {
      Object.defineProperty(window.screen, 'orientation', { value: undefined, configurable: true });
    }
  });
});

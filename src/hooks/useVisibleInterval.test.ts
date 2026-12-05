// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { startVisibleInterval, useVisibleInterval } from './useVisibleInterval';

let visibility: DocumentVisibilityState = 'visible';

function setVisibility(state: DocumentVisibilityState) {
  visibility = state;
  document.dispatchEvent(new Event('visibilitychange'));
}

beforeEach(() => {
  vi.useFakeTimers();
  visibility = 'visible';
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('useVisibleInterval', () => {
  it('runs at once and then every interval while visible', () => {
    const cb = vi.fn();
    renderHook(() => useVisibleInterval(cb, 1000));
    expect(cb).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(3000);
    expect(cb).toHaveBeenCalledTimes(4);
  });

  it('stops while hidden and runs at once when visible again', () => {
    const cb = vi.fn();
    renderHook(() => useVisibleInterval(cb, 1000));
    setVisibility('hidden');
    vi.advanceTimersByTime(10_000);
    expect(cb).toHaveBeenCalledTimes(1);
    setVisibility('visible');
    expect(cb).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(1000);
    expect(cb).toHaveBeenCalledTimes(3);
  });

  it('does not start while the page is hidden', () => {
    visibility = 'hidden';
    const cb = vi.fn();
    renderHook(() => useVisibleInterval(cb, 1000));
    vi.advanceTimersByTime(5000);
    expect(cb).not.toHaveBeenCalled();
  });

  it('stops on unmount and leaves no timer or listener behind', () => {
    const cb = vi.fn();
    const { unmount } = renderHook(() => useVisibleInterval(cb, 1000));
    unmount();
    expect(vi.getTimerCount()).toBe(0);
    setVisibility('hidden');
    setVisibility('visible');
    vi.advanceTimersByTime(5000);
    expect(cb).toHaveBeenCalledTimes(1);
  });

  it('does nothing while disabled, and starts when enabled', () => {
    const cb = vi.fn();
    const { rerender } = renderHook(({ on }) => useVisibleInterval(cb, 1000, on), { initialProps: { on: false } });
    vi.advanceTimersByTime(5000);
    expect(cb).not.toHaveBeenCalled();
    rerender({ on: true });
    expect(cb).toHaveBeenCalledTimes(1);
  });

  it('always calls the latest callback without restarting the timer', () => {
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = renderHook(({ cb }) => useVisibleInterval(cb, 1000), { initialProps: { cb: first } });
    rerender({ cb: second });
    vi.advanceTimersByTime(1000);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
  });
});

describe('startVisibleInterval', () => {
  it('waits one interval before the first call and pauses while hidden', () => {
    const cb = vi.fn();
    const stop = startVisibleInterval(cb, 500);
    expect(cb).not.toHaveBeenCalled();
    vi.advanceTimersByTime(500);
    expect(cb).toHaveBeenCalledTimes(1);
    setVisibility('hidden');
    vi.advanceTimersByTime(5000);
    expect(cb).toHaveBeenCalledTimes(1);
    setVisibility('visible');
    expect(cb).toHaveBeenCalledTimes(2);
    stop();
    vi.advanceTimersByTime(5000);
    expect(cb).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });
});

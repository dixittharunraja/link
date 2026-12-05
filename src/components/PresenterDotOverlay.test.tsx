// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render } from '@testing-library/react';
import PresenterDotOverlay, { type PresenterMoveHandler } from './PresenterDotOverlay';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function setup() {
  const ref: { current: PresenterMoveHandler | null } = { current: null };
  const onClose = vi.fn();
  const view = render(<PresenterDotOverlay moveHandlerRef={ref} onClose={onClose} />);
  const dot = view.container.querySelector('[aria-hidden="true"] > div') as HTMLDivElement;
  const move = (dx: number, dy: number, stop = false) => act(() => ref.current?.(dx, dy, stop));
  return { ref, onClose, view, dot, move };
}

describe('PresenterDotOverlay', () => {
  it('starts centred, hidden from screen readers, and installs its move handler', () => {
    const { ref, dot, view } = setup();
    expect(ref.current).toBeTypeOf('function');
    expect(dot.style.left).toBe('50%');
    expect(view.container.firstElementChild).toHaveAttribute('aria-hidden', 'true');
  });

  it('moves the dot by the deltas and keeps it on screen', () => {
    const { dot, move } = setup();
    move(0.1, 0);
    expect(dot.style.left).toBe('60%');
    move(5, 0);
    expect(dot.style.left).toBe('100%');
    move(-5, -5);
    expect(dot.style.left).toBe('0%');
    expect(dot.style.top).toBe('0%');
  });

  it('closes shortly after motion stops, and at once on a stop', () => {
    const { onClose, move } = setup();
    move(0.01, 0.01);
    vi.advanceTimersByTime(400);
    move(0.01, 0.01);
    vi.advanceTimersByTime(400);
    expect(onClose).not.toHaveBeenCalled();
    vi.advanceTimersByTime(100);
    expect(onClose).toHaveBeenCalledTimes(1);
    move(0, 0, true);
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('removes the handler when it unmounts', () => {
    const { ref, view } = setup();
    view.unmount();
    expect(ref.current).toBeNull();
  });
});

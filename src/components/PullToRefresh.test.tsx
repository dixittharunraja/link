// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { act, render } from '@testing-library/react';

const platform = vi.hoisted(() => ({ android: true, tv: false }));
vi.mock('../utils/platform', () => ({
  get IS_ANDROID() {
    return platform.android;
  },
  get IS_TV() {
    return platform.tv;
  },
}));

import PullToRefresh, { rubberBand } from './PullToRefresh';

function touch(type: 'touchstart' | 'touchmove' | 'touchend', x: number, y: number, target: EventTarget = document.body) {
  const event = new Event(type, { bubbles: true, cancelable: true }) as Event & { touches: { clientX: number; clientY: number }[] };
  Object.defineProperty(event, 'touches', { value: type === 'touchend' ? [] : [{ clientX: x, clientY: y }] });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

const indicator = () => document.querySelector('.pull-refresh-indicator');
const advance = async (ms: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};
let onRefresh: Mock<() => Promise<void>>;

beforeEach(() => {
  platform.android = true;
  platform.tv = false;
  vi.useFakeTimers();
  onRefresh = vi.fn(() => Promise.resolve());
});
afterEach(() => vi.useRealTimers());

describe('PullToRefresh', () => {
  it('fills a ring as the pull grows, then refreshes in place (no reload) and slides back when done', async () => {
    let finish: () => void = () => {};
    onRefresh.mockImplementation(() => new Promise<void>((resolve) => { finish = resolve; }));
    render(<PullToRefresh onRefresh={onRefresh} />);
    expect(indicator()).toBeNull();
    touch('touchstart', 100, 50);
    const move = touch('touchmove', 102, 150);
    expect(move.defaultPrevented).toBe(true);
    expect(indicator()).not.toBeNull();
    expect(indicator()).not.toHaveClass('chr-pull-ready');
    touch('touchmove', 102, 500);
    expect(indicator()).toHaveClass('chr-pull-ready');
    touch('touchend', 0, 0);
    await advance(0);
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(document.querySelector('.chr-pull-ring-spinning')).not.toBeNull();

    // Another pull while it refreshes is ignored.
    touch('touchstart', 100, 50);
    touch('touchmove', 100, 500);
    touch('touchend', 0, 0);
    expect(onRefresh).toHaveBeenCalledTimes(1);

    await act(async () => finish());
    await advance(600);
    await advance(200);
    expect(indicator()).toBeNull();
  });

  it('gives up waiting on a refresh that never ends', async () => {
    onRefresh.mockImplementation(() => new Promise(() => {}));
    render(<PullToRefresh onRefresh={onRefresh} />);
    touch('touchstart', 100, 50);
    touch('touchmove', 100, 500);
    touch('touchend', 0, 0);
    await advance(8000);
    await advance(1000);
    expect(indicator()).toBeNull();
  });

  it('springs back without refreshing after a short pull', async () => {
    render(<PullToRefresh onRefresh={onRefresh} />);
    touch('touchstart', 100, 50);
    touch('touchmove', 100, 120);
    touch('touchend', 0, 0);
    await advance(1000);
    expect(indicator()).toBeNull();
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it('pulls easily at first and ever more stiffly, never past its limit', () => {
    expect(rubberBand(0)).toBe(0);
    expect(rubberBand(100)).toBeGreaterThan(rubberBand(300) - rubberBand(200));
    expect(rubberBand(5000)).toBeLessThanOrEqual(100);
  });

  it('ignores pulls that go sideways or upwards', () => {
    render(<PullToRefresh onRefresh={onRefresh} />);
    touch('touchstart', 100, 50);
    touch('touchmove', 300, 60);
    expect(indicator()).toBeNull();
    touch('touchstart', 100, 100);
    touch('touchmove', 100, 50);
    expect(indicator()).toBeNull();
  });

  it('ignores drags on the remote-input surfaces and inside scrolled content', () => {
    render(<PullToRefresh onRefresh={onRefresh} />);
    const surface = document.createElement('div');
    surface.id = 'touchpadSurface';
    document.body.appendChild(surface);
    touch('touchstart', 100, 20, surface);
    touch('touchmove', 100, 300, surface);
    expect(indicator()).toBeNull();

    const scroller = document.createElement('div');
    Object.defineProperty(scroller, 'scrollTop', { value: 40 });
    document.body.appendChild(scroller);
    touch('touchstart', 100, 20, scroller);
    touch('touchmove', 100, 300, scroller);
    expect(indicator()).toBeNull();
    surface.remove();
    scroller.remove();
  });

  it('does nothing while disabled, and cancels a pull when it becomes disabled', () => {
    const { rerender } = render(<PullToRefresh disabled onRefresh={onRefresh} />);
    touch('touchstart', 100, 20);
    touch('touchmove', 100, 300);
    expect(indicator()).toBeNull();
    rerender(<PullToRefresh onRefresh={onRefresh} />);
    touch('touchstart', 100, 20);
    touch('touchmove', 100, 200);
    expect(indicator()).not.toBeNull();
    rerender(<PullToRefresh disabled onRefresh={onRefresh} />);
    expect(indicator()).toBeNull();
    touch('touchmove', 100, 300);
    expect(indicator()).toBeNull();
  });

  it('is inert on a TV', () => {
    platform.tv = true;
    render(<PullToRefresh onRefresh={onRefresh} />);
    touch('touchstart', 100, 20);
    touch('touchmove', 100, 300);
    expect(indicator()).toBeNull();
  });
});

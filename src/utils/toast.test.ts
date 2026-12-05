import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dismissToast, getToasts, subscribeToasts, toast } from './toast';

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  getToasts().forEach((item) => dismissToast(item.id));
  vi.useRealTimers();
});

describe('toast queue', () => {
  it('queues notices and tells subscribers', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeToasts(listener);
    toast.info('hello');
    toast.success('saved');
    expect(getToasts().map((i) => [i.kind, i.message])).toEqual([
      ['info', 'hello'],
      ['success', 'saved'],
    ]);
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
    toast.error('boom');
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('dismisses info after 4 s and errors after 7 s', () => {
    toast.info('short');
    toast.error('long');
    vi.advanceTimersByTime(4000);
    expect(getToasts().map((i) => i.message)).toEqual(['long']);
    vi.advanceTimersByTime(3000);
    expect(getToasts()).toEqual([]);
  });

  it('shows a repeated message once and restarts its timer', () => {
    toast.error('retry failed');
    vi.advanceTimersByTime(6000);
    toast.error('retry failed');
    expect(getToasts()).toHaveLength(1);
    vi.advanceTimersByTime(6000);
    expect(getToasts()).toHaveLength(1);
    vi.advanceTimersByTime(1000);
    expect(getToasts()).toHaveLength(0);
  });

  it('keeps only the three newest notices', () => {
    ['a', 'b', 'c', 'd'].forEach((m) => toast.info(m));
    expect(getToasts().map((i) => i.message)).toEqual(['b', 'c', 'd']);
  });

  it('ignores dismissing an unknown id without notifying', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeToasts(listener);
    dismissToast(9999);
    expect(listener).not.toHaveBeenCalled();
    unsubscribe();
  });
});

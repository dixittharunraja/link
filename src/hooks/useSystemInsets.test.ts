// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';

const platform = vi.hoisted(() => ({ android: true }));
vi.mock('../utils/platform', async (orig) => ({
  ...(await orig<typeof import('../utils/platform')>()),
  get IS_ANDROID() {
    return platform.android;
  },
}));

import { fakeLink } from '../test/fakeLink';
import { applySystemInsets, useSystemInsets } from './useSystemInsets';
import { parseSystemInsets } from '../bridge/payloads';

const inset = (side: string) => document.documentElement.style.getPropertyValue(`--inset-${side}`);

describe('system insets', () => {
  it('keep the layout clear of a three-button navigation bar, and follow it when it changes', async () => {
    fakeLink.mock('getSystemInsets').mockResolvedValue({ top: 24, right: 0, bottom: 48, left: 0 });
    const { unmount } = renderHook(() => useSystemInsets());
    await act(async () => {});
    expect(inset('bottom')).toBe('max(env(safe-area-inset-bottom, 0px), 48px)');
    expect(inset('top')).toBe('max(env(safe-area-inset-top, 0px), 24px)');
    // Switched to gesture navigation: a thin bar.
    act(() => fakeLink.emit('onSystemInsets', { top: 24, right: 0, bottom: 16, left: 0 }));
    expect(inset('bottom')).toBe('max(env(safe-area-inset-bottom, 0px), 16px)');
    unmount();
    expect(fakeLink.listenerCount('onSystemInsets')).toBe(0);
  });

  it('asks nothing on a PC', () => {
    platform.android = false;
    renderHook(() => useSystemInsets());
    expect(fakeLink.mock('getSystemInsets')).not.toHaveBeenCalled();
    platform.android = true;
  });

  it('applies to any element, and reads only sane pixel values from the phone', () => {
    const el = document.createElement('div');
    applySystemInsets({ top: 1, right: 2, bottom: 3, left: 4 }, el);
    expect(el.style.getPropertyValue('--inset-left')).toBe('max(env(safe-area-inset-left, 0px), 4px)');
    expect(parseSystemInsets({ top: 30.4, right: -5, bottom: 'x', left: 9999 })).toEqual({ top: 30, right: 0, bottom: 0, left: 0 });
  });
});

// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { fakeLink } from '../test/fakeLink';
import { installLink } from '../test/mockLink';
import { useRemoteControlHost } from './useRemoteControlHost';

describe('useRemoteControlHost', () => {
  it('only the device it shares with ends the sharing', async () => {
    const stopRemoteControlHost = vi.fn(() => Promise.resolve());
    installLink({
      isMobile: true,
      requestRemoteControlHost: vi.fn(() => Promise.resolve(true)),
      stopRemoteControlHost,
      onRemoteControlSignal: fakeLink.api.onRemoteControlSignal,
    });
    renderHook(() => useRemoteControlHost());
    fakeLink.emit('onRemoteControlSignal', 'viewer', { type: 'request' });
    await waitFor(() => expect(window.link.requestRemoteControlHost).toHaveBeenCalledWith('viewer'));
    await Promise.resolve();
    // A PC this phone is watching stops its own stream: this phone keeps sharing.
    fakeLink.emit('onRemoteControlSignal', 'other-pc', { type: 'stop' });
    expect(stopRemoteControlHost).not.toHaveBeenCalled();
    fakeLink.emit('onRemoteControlSignal', 'viewer', { type: 'stop' });
    expect(stopRemoteControlHost).toHaveBeenCalledTimes(1);
  });
});

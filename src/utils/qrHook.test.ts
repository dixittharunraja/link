// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { fakeLink } from '../test/fakeLink';

const encoder = vi.hoisted(() => ({ toDataURL: vi.fn((text: string) => Promise.resolve(`data:${text}`)) }));
vi.mock('qrcode', () => ({ default: encoder }));

import { createLinkQrDataUrl, createPairingQrDataUrl, useHostQrCode } from './qr';

afterEach(() => vi.useRealTimers());

const FP = 'ab'.repeat(32);

describe('QR data URLs', () => {
  it('builds link: codes from an address, adding the port once', async () => {
    expect(await createLinkQrDataUrl('10.0.0.2', 7000)).toBe('data:link:10.0.0.2:7000');
    expect(await createLinkQrDataUrl('10.0.0.2')).toBe('data:link:10.0.0.2');
    expect(await createLinkQrDataUrl('link:10.0.0.2', 7000)).toBe('data:link:10.0.0.2:7000');
    expect(await createLinkQrDataUrl('link:10.0.0.2:7000', 7000)).toBe('data:link:10.0.0.2:7000');
  });

  it('encodes a pairing code in upper case for the alphanumeric mode', async () => {
    expect(await createPairingQrDataUrl('10.0.0.2', 1716, FP, 'cd'.repeat(16))).toBe(
      `data:linkpair:10.0.0.2:1716:${FP.toUpperCase()}:${'CD'.repeat(16)}`,
    );
  });
});

describe('useHostQrCode', () => {
  it('shows nothing while not hosting', () => {
    const { result } = renderHook(() => useHostQrCode(false, { ipAddress: '10.0.0.2' }, 7000));
    expect(result.current).toBeNull();
    expect(fakeLink.mock('openGuestQr')).not.toHaveBeenCalled();
  });

  it('draws a verified tool code for every address, renews its token and closes it when hidden', async () => {
    // Only the renewal interval is faked; vi.waitFor polls on real timers.
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    fakeLink.mock('openGuestQr').mockResolvedValue({ fingerprint: FP, token: 't1' });
    fakeLink.mock('refreshGuestQr').mockResolvedValue('t2');
    const identity = { ipAddresses: ['10.0.0.2', '192.168.1.4'] };
    const { result, rerender } = renderHook(({ hosting }) => useHostQrCode(hosting, identity, 7000), { initialProps: { hosting: true } });
    await vi.waitFor(() => expect(result.current).toBe(`data:link:10.0.0.2,192.168.1.4:7000:${FP}:t1`));
    await act(async () => {
      vi.advanceTimersByTime(30000);
    });
    await vi.waitFor(() => expect(result.current).toBe(`data:link:10.0.0.2,192.168.1.4:7000:${FP}:t2`));
    rerender({ hosting: false });
    expect(result.current).toBeNull();
    expect(fakeLink.mock('closeGuestQr')).toHaveBeenCalledWith(7000);
  });

  it('falls back to a plain address code on a build without verified codes', async () => {
    fakeLink.remove('openGuestQr');
    const { result } = renderHook(() => useHostQrCode(true, undefined, 7000));
    await waitFor(() => expect(result.current).toBe('data:link:127.0.0.1:7000'));
  });

  it('logs and shows nothing when the code cannot be opened', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    fakeLink.mock('openGuestQr').mockRejectedValue(new Error('busy'));
    const { result } = renderHook(() => useHostQrCode(true, { ipAddress: '10.0.0.2' }, 7000));
    await waitFor(() => expect(error).toHaveBeenCalled());
    expect(result.current).toBeNull();
  });
});

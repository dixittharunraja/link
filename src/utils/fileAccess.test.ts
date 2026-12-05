import { describe, expect, it } from 'vitest';
import { hasFileAccess } from './fileAccess';
import type { PeerDevice } from '../types/peer';

const peer = (over: Partial<PeerDevice>): PeerDevice => ({ deviceId: 'p', name: 'Phone', trusted: true, connected: true, ...over }) as PeerDevice;

describe('hasFileAccess', () => {
  it('needs a paired, connected device that is not denied file access', () => {
    expect(hasFileAccess(peer({}))).toBe(true);
    expect(hasFileAccess(peer({ allowedCapabilities: ['fileaccess', 'ring'] }))).toBe(true);
    expect(hasFileAccess(peer({ allowedCapabilities: ['ring'] }))).toBe(false);
    expect(hasFileAccess(peer({ trusted: false }))).toBe(false);
    expect(hasFileAccess(peer({ connected: false }))).toBe(false);
  });
});

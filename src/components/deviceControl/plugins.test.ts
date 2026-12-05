import { describe, expect, it, vi } from 'vitest';
import { activePlugins, groupPlugins, isAllowedBy } from './plugins';
import { makePeer } from '../../test/peers';
import type { PluginContext } from './types';

const ctx: PluginContext = {
  onClose: vi.fn(),
  onToggleRing: vi.fn(),
  onLock: vi.fn(),
  onSpeedTest: vi.fn(),
  onToggleFlashlight: vi.fn(),
  onToggleDnd: vi.fn(),
  onLocate: vi.fn(),
  onShowRemoteControl: vi.fn(),
};

const ids = (device: Parameters<typeof activePlugins>[0], mobile = false) => activePlugins(device, ctx, mobile).map((p) => p.id);

describe('device actions', () => {
  it('allows everything until the peer sends its list, then only what it lists', () => {
    expect(isAllowedBy(makePeer({ deviceId: 'a' }), 'camera')).toBe(true);
    expect(isAllowedBy(makePeer({ deviceId: 'a', allowedCapabilities: [] }), 'camera')).toBe(false);
    expect(isAllowedBy(makePeer({ deviceId: 'a', allowedCapabilities: [] }), undefined)).toBe(true);
  });

  it('offers nothing that needs a target type to a device of an unknown type', () => {
    const device = makePeer({ deviceId: 'x', deviceType: 'watch', incomingCapabilities: ['link.location.request', 'link.remotecontrol.signal'] });
    expect(ids(device)).toEqual(['speedtest']);
  });

  it('leaves out a tool whose screen the host does not provide', () => {
    const device = makePeer({ deviceId: 'pc', deviceType: 'desktop', incomingCapabilities: ['link.remotecontrol.signal'] });
    expect(ids(device)).toContain('remotecontrol');
    expect(ids(device, true)).not.toContain('secondscreen');
  });

  it('groups actions in their fixed order, and runs the one picked', () => {
    const device = makePeer({ deviceId: 'p', incomingCapabilities: ['link.lock', 'link.findmydevice.request', 'link.location.request'] });
    const [quick, tools] = groupPlugins(activePlugins(device, ctx, false));
    expect(quick.label).toBe('Quick');
    expect(quick.plugins.map((p) => p.id)).toEqual(['locate', 'lock', 'ring', 'speedtest']);
    expect(tools.plugins).toEqual([]);
    quick.plugins[0].onClick('p', ctx, device);
    expect(ctx.onLocate).toHaveBeenCalled();
  });
});

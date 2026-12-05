// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { fakeLink } from '../test/fakeLink';
import { usePermissionSetup } from './usePermissionSetup';
import PermissionSetup from '../components/app/PermissionSetup';
import { presetPermissions, unsetPermission, RECOMMENDED_KEYS, UNGATED_KEYS } from '../utils/permissionPresets';
import type { DevicePermissions } from '../types/link';

function setup(initial: DevicePermissions = {}) {
  const addLog = vi.fn();
  const hook = renderHook(() => {
    const [perms, setPerms] = useState<DevicePermissions>(initial);
    return { ...usePermissionSetup(perms, setPerms, addLog), perms };
  });
  return { addLog, ...hook };
}

describe('permission presets', () => {
  it('match the PC and phone: Recommended leaves the powerful features off', () => {
    const rec = presetPermissions('recommended');
    for (const key of RECOMMENDED_KEYS) expect(rec[key]).toBe(true);
    for (const key of UNGATED_KEYS) expect(rec[key]).toBe(true);
    for (const key of ['fileaccess', 'remoteinput', 'remotecontrol', 'runcommand', 'camera'] as const) expect(rec[key]).toBe(false);
    expect(Object.values(presetPermissions('full')).every(Boolean)).toBe(true);
  });

  it('show an unset switch as off unless it is a simple control', () => {
    expect(unsetPermission('clipboard')).toBe(false);
    expect(unsetPermission('lock')).toBe(true);
  });
});

describe('usePermissionSetup', () => {
  it('opens the switches for devices still pending at startup and for ones that connect later, one at a time', async () => {
    fakeLink.mock('getPermissionSetupPending').mockResolvedValue(['pc-1']);
    const { result } = setup();
    await waitFor(() => expect(result.current.choosing).toBe('pc-1'));
    act(() => fakeLink.emit('onPermissionSetupNeeded', 'tv-1'));
    act(() => fakeLink.emit('onPermissionSetupNeeded', 'pc-1'));
    act(() => result.current.doneChoosing());
    expect(result.current.choosing).toBe('tv-1');
  });

  it('opens on Recommended, saves it, and answers the step when the list closes', () => {
    const { result } = setup({ other: { clipboard: false } });
    act(() => fakeLink.emit('onPermissionSetupNeeded', 'tv-1'));
    expect(result.current.choosing).toBe('tv-1');
    expect(result.current.perms['tv-1']).toEqual(presetPermissions('recommended'));
    expect(result.current.perms.other).toEqual({ clipboard: false });
    expect(fakeLink.mock('setPermissions')).toHaveBeenCalledWith(result.current.perms);
    expect(fakeLink.mock('completePermissionSetup')).not.toHaveBeenCalled();
    act(() => result.current.doneChoosing());
    expect(fakeLink.mock('completePermissionSetup')).toHaveBeenCalledWith('tv-1');
    expect(result.current.choosing).toBeNull();
  });

  it('applies Recommended once, so a switch the user moves is not undone', () => {
    const { result } = setup();
    act(() => fakeLink.emit('onPermissionSetupNeeded', 'tv-1'));
    expect(fakeLink.mock('setPermissions')).toHaveBeenCalledTimes(1);
    act(() => fakeLink.emit('onPermissionSetupNeeded', 'pc-2'));
    expect(fakeLink.mock('setPermissions')).toHaveBeenCalledTimes(1);
    expect(result.current.choosing).toBe('tv-1');
  });

  it('puts the switches back when the save fails', async () => {
    fakeLink.mock('setPermissions').mockRejectedValue(new Error('disk full'));
    const { result, addLog } = setup({ 'pc-1': { clipboard: false } });
    act(() => fakeLink.emit('onPermissionSetupNeeded', 'pc-1'));
    await waitFor(() => expect(result.current.perms['pc-1']).toEqual({ clipboard: false }));
    expect(addLog).toHaveBeenCalledWith(expect.stringContaining('disk full'));
  });

  it('unsubscribes on unmount', () => {
    const { unmount } = setup();
    expect(fakeLink.listenerCount('onPermissionSetupNeeded')).toBe(1);
    unmount();
    expect(fakeLink.listenerCount('onPermissionSetupNeeded')).toBe(0);
  });
});

describe('PermissionSetup dialog', () => {
  const base = {
    choosing: null,
    peers: new Map([['pc-1', { deviceId: 'pc-1', name: 'Office PC', trusted: true, connected: true }]]),
    getPermission: () => false,
    setPermission: vi.fn(),
    doneChoosing: vi.fn(),
  };

  it('is the permission switches of the new device', () => {
    render(<PermissionSetup {...base} choosing="pc-1" />);
    expect(screen.getByRole('dialog', { name: 'Office PC permissions' })).toBeTruthy();
  });

  it('shows nothing when no step is due', () => {
    const { container } = render(<PermissionSetup {...base} />);
    expect(container.innerHTML).toBe('');
  });
});

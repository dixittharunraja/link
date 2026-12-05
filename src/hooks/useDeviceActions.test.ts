// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { fakeLink } from '../test/fakeLink';
import { getToasts } from '../utils/toast';
import { useDeviceActions } from './useDeviceActions';
import type { PeerMap } from '../state/peerMaps';
import type { PeerDevice, VolumeSink } from '../types/peer';
import type { ModalDialogProps } from '../components/ModalDialog';
import type { DevicePermissions } from './useDevices';

const ID = 'phone-123456789';

function setup(peer: Partial<PeerDevice> = {}, initialPerms: DevicePermissions = {}) {
  const addLog = vi.fn();
  const showInfo = vi.fn();
  const hook = renderHook(() => {
    const [peers, setPeers] = useState<PeerMap>(new Map([[ID, { deviceId: ID, name: 'Pixel', trusted: true, connected: true, ...peer }]]));
    const [volumeSinks, setVolumeSinks] = useState<Map<string, VolumeSink[]>>(
      new Map([[ID, [{ name: 'speaker', description: 'Speaker', volume: 20, muted: false }, { name: 'hdmi', description: 'HDMI', volume: 5, muted: true }]]]),
    );
    const [devicePermissions, setDevicePermissions] = useState<DevicePermissions>(initialPerms);
    const [modal, setActiveModal] = useState<ModalDialogProps | null>(null);
    const actions = useDeviceActions({
      peers, setPeers, volumeSinks, setVolumeSinks, devicePermissions, setDevicePermissions, addLog, setActiveModal, showInfo,
    });
    return { ...actions, peers, volumeSinks, devicePermissions, modal };
  });
  return { addLog, showInfo, ...hook };
}

const lastErrorToast = () => getToasts().filter((toastItem) => toastItem.kind === 'error').at(-1)?.message;

describe('useDeviceActions: permissions', () => {
  it('saves a permission change optimistically', async () => {
    const { result, addLog } = setup({}, { [ID]: { fileaccess: false } });
    act(() => result.current.handleSetPermission(ID, 'fileaccess', true));
    expect(result.current.devicePermissions[ID].fileaccess).toBe(true);
    expect(fakeLink.mock('setPermissions')).toHaveBeenCalledWith({ [ID]: { fileaccess: true } });
    await waitFor(() => expect(addLog).toHaveBeenCalledWith('Permission updated: phone-12 [fileaccess] = true'));
  });

  it('reverts only the failed key when the save fails, and says so', async () => {
    let rejectSave: (err: Error) => void = () => {};
    fakeLink.mock('setPermissions')
      .mockImplementationOnce(() => new Promise<boolean>((_resolve, reject) => { rejectSave = reject; }))
      .mockResolvedValue(true);
    const { result, showInfo } = setup({}, { [ID]: { fileaccess: false, lock: false } });

    act(() => result.current.handleSetPermission(ID, 'fileaccess', true));
    // A second toggle while the first save is still in flight.
    act(() => result.current.handleSetPermission(ID, 'lock', true));
    expect(result.current.devicePermissions[ID]).toEqual({ fileaccess: true, lock: true });

    await act(async () => rejectSave(new Error('disk full')));
    expect(result.current.devicePermissions[ID]).toEqual({ fileaccess: false, lock: true });
    expect(showInfo).toHaveBeenCalledWith('Permission not turned on', 'It stays off: disk full');
  });

  it('keeps a permission off when its turning on is declined on this device', async () => {
    // set_permissions confirms an off-to-on change natively and rejects when it is declined.
    fakeLink.mock('setPermissions').mockRejectedValue('Not changed');
    const { result, showInfo } = setup({}, { [ID]: { remotecontrol: false } });
    act(() => result.current.handleSetPermission(ID, 'remotecontrol', true));
    await waitFor(() => expect(result.current.devicePermissions[ID]).toEqual({ remotecontrol: false }));
    expect(showInfo).toHaveBeenCalledWith('Permission not turned on', 'It stays off: Not changed');
  });

  it('says a permission was not saved when turning it off fails', async () => {
    fakeLink.mock('setPermissions').mockRejectedValue(new Error('disk full'));
    const { result, showInfo } = setup({}, { [ID]: { fileaccess: true } });
    act(() => result.current.handleSetPermission(ID, 'fileaccess', false));
    await waitFor(() => expect(result.current.devicePermissions[ID]).toEqual({ fileaccess: true }));
    expect(showInfo).toHaveBeenCalledWith('Permission not saved', 'disk full');
  });

  it('removes a key that did not exist before when its save fails', async () => {
    fakeLink.mock('setPermissions').mockRejectedValue(new Error('no'));
    const { result } = setup();
    act(() => result.current.handleSetPermission(ID, 'camera', false));
    expect(result.current.devicePermissions[ID]).toEqual({ camera: false });
    await waitFor(() => expect(result.current.devicePermissions[ID]).toEqual({}));
  });
});

describe('useDeviceActions: device controls', () => {
  it('rings and stops ringing', () => {
    const { result } = setup();
    act(() => result.current.handleToggleRing(ID));
    expect(fakeLink.mock('sendFindMyDevice')).toHaveBeenCalledWith(ID);
    expect(result.current.peers.get(ID)?.isRinging).toBe(true);
    act(() => result.current.handleToggleRing(ID));
    expect(fakeLink.mock('sendStopRinging')).toHaveBeenCalledWith(ID);
    expect(result.current.peers.get(ID)?.isRinging).toBe(false);
    act(() => result.current.handleToggleRing('missing'));
    expect(fakeLink.mock('sendFindMyDevice')).toHaveBeenCalledTimes(1);
  });

  it('puts the ring switch back and says so when the device cannot be rung', async () => {
    fakeLink.mock('sendFindMyDevice').mockRejectedValue('device offline');
    const { result } = setup();
    act(() => result.current.handleToggleRing(ID));
    expect(result.current.peers.get(ID)?.isRinging).toBe(true);
    await waitFor(() => expect(result.current.peers.get(ID)?.isRinging).toBe(false));
    expect(lastErrorToast()).toBe('Could not ring the device: device offline');
  });

  it('keeps showing the ringing when stopping it fails', async () => {
    fakeLink.mock('sendStopRinging').mockRejectedValue(new Error('timed out'));
    const { result } = setup({ isRinging: true });
    act(() => result.current.handleToggleRing(ID));
    await waitFor(() => expect(lastErrorToast()).toBe('Could not stop the ringing: timed out'));
    expect(result.current.peers.get(ID)?.isRinging).toBe(true);
  });

  it('brings a device back to the list when unpairing it fails', async () => {
    fakeLink.mock('unpair').mockRejectedValue('store locked');
    const { result } = setup();
    act(() => result.current.handleUnpair(ID));
    expect(result.current.peers.has(ID)).toBe(false);
    await waitFor(() => expect(result.current.peers.get(ID)?.name).toBe('Pixel'));
    expect(lastErrorToast()).toBe('Could not remove the device: store locked');
  });

  it('reports a volume, mute or command that did not reach the device, and puts the volume back', async () => {
    fakeLink.mock('sendSetVolume').mockRejectedValue('gone');
    fakeLink.mock('sendSetMute').mockRejectedValue('gone');
    fakeLink.mock('sendRunCommandTrigger').mockRejectedValue('gone');
    const { result } = setup();
    const speakerVolume = () => result.current.volumeSinks.get(ID)?.find((s) => s.name === 'speaker')?.volume;

    act(() => result.current.handleSetVolume(ID, 'speaker', 70));
    expect(speakerVolume()).toBe(70);
    await waitFor(() => expect(speakerVolume()).toBe(20));
    expect(lastErrorToast()).toBe('Could not change the volume: gone');

    act(() => result.current.handleToggleMute(ID, 'speaker'));
    await waitFor(() => expect(lastErrorToast()).toBe('Could not change mute: gone'));

    act(() => result.current.handleRunCommandTrigger(ID, 'backup'));
    await waitFor(() => expect(lastErrorToast()).toBe('Could not run the command: gone'));
  });

  it('keeps a newer volume when an older one fails', async () => {
    let rejectFirst: (err: string) => void = () => {};
    fakeLink.mock('sendSetVolume')
      .mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectFirst = reject; }))
      .mockResolvedValue(undefined);
    const { result } = setup();
    act(() => result.current.handleSetVolume(ID, 'speaker', 40));
    act(() => result.current.handleSetVolume(ID, 'speaker', 60));
    await act(async () => rejectFirst('busy'));
    expect(result.current.volumeSinks.get(ID)?.find((s) => s.name === 'speaker')?.volume).toBe(60);
  });

  it('locks and rolls back a failed lock with a toast', async () => {
    fakeLink.mock('sendLockRequest').mockRejectedValue(new Error('denied'));
    const { result, addLog } = setup();
    act(() => result.current.handleLock(ID));
    expect(fakeLink.mock('sendLockRequest')).toHaveBeenCalledWith(ID, true);
    await waitFor(() => expect(result.current.peers.get(ID)?.isLocked).toBe(false));
    expect(addLog).toHaveBeenCalledWith('Lock request failed: denied');
    expect(lastErrorToast()).toContain('denied');
    act(() => result.current.handleLock('missing'));
  });

  it('asks a locked device for its real lock state instead of unlocking', async () => {
    fakeLink.mock('sendLockStatusRequest').mockRejectedValue(new Error('gone'));
    const { result, addLog } = setup({ isLocked: true });
    act(() => result.current.handleLock(ID));
    expect(fakeLink.mock('sendLockRequest')).not.toHaveBeenCalled();
    await waitFor(() => expect(addLog).toHaveBeenCalledWith('Lock status query failed: gone'));
    expect(lastErrorToast()).toContain('gone');
  });

  it('toggles the flashlight and reverts on failure', async () => {
    const { result } = setup();
    act(() => result.current.handleToggleFlashlight(ID));
    expect(fakeLink.mock('sendFlashlightToggle')).toHaveBeenCalledWith(ID, true);
    expect(result.current.peers.get(ID)?.flashlight).toBe(true);

    fakeLink.mock('sendFlashlightToggle').mockRejectedValueOnce(new Error('busy'));
    act(() => result.current.handleToggleFlashlight(ID));
    expect(result.current.peers.get(ID)?.flashlight).toBe(false);
    await waitFor(() => expect(lastErrorToast()).toContain('busy'));
    expect(result.current.peers.get(ID)?.flashlight).toBe(true);
    act(() => result.current.handleToggleFlashlight('missing'));
  });

  it('toggles do not disturb and reverts on failure', async () => {
    const { result } = setup({ dnd: { enabled: false, granted: false } });
    act(() => result.current.handleToggleDnd(ID));
    expect(fakeLink.mock('sendDndSet')).toHaveBeenCalledWith(ID, true);
    expect(result.current.peers.get(ID)?.dnd).toEqual({ enabled: true, granted: false });

    fakeLink.mock('sendDndSet').mockRejectedValueOnce(new Error('no access'));
    act(() => result.current.handleToggleDnd(ID));
    await waitFor(() => expect(result.current.peers.get(ID)?.dnd?.enabled).toBe(true));
    expect(lastErrorToast()).toContain('no access');
    act(() => result.current.handleToggleDnd('missing'));
  });

  it('runs a speed test, shows the results and clears the busy state', async () => {
    const { result } = setup();
    act(() => result.current.handleSpeedTest(ID));
    expect(result.current.activeSpeedTestDeviceId).toBe(ID);
    await waitFor(() => expect(result.current.modal?.type).toBe('speed-test'));
    expect(result.current.modal?.speedTestResults).toEqual({ latencyMs: 3, uploadSpeedMbps: 100, downloadSpeedMbps: 200 });
    expect(result.current.activeSpeedTestDeviceId).toBeNull();
    act(() => result.current.modal?.onConfirm?.());
    expect(result.current.modal).toBeNull();
  });

  it('reports a failed speed test', async () => {
    fakeLink.mock('runSpeedTest').mockRejectedValue(new Error('timeout'));
    const { result, showInfo } = setup();
    act(() => result.current.handleSpeedTest(ID));
    await waitFor(() => expect(showInfo).toHaveBeenCalledWith('Speed test failed', 'timeout'));
    expect(result.current.activeSpeedTestDeviceId).toBeNull();
  });

  it('unpairs, renames, triggers commands', async () => {
    const { result, addLog, showInfo } = setup();
    await act(() => result.current.handleRenameTrustedDevice(ID, 'Work'));
    expect(result.current.peers.get(ID)?.name).toBe('Work');

    fakeLink.mock('renameTrustedDevice').mockRejectedValueOnce(new Error('taken'));
    await act(() => result.current.handleRenameTrustedDevice(ID, 'Other'));
    expect(showInfo).toHaveBeenCalledWith('Rename failed', 'taken');
    expect(result.current.peers.get(ID)?.name).toBe('Work');

    act(() => result.current.handleRunCommandTrigger(ID, 'backup'));
    expect(fakeLink.mock('sendRunCommandTrigger')).toHaveBeenCalledWith(ID, 'backup');
    expect(addLog).toHaveBeenCalledWith('Triggered command "backup" on phone-12');

    act(() => result.current.handleUnpair(ID));
    expect(result.current.peers.has(ID)).toBe(false);
    expect(fakeLink.mock('unpair')).toHaveBeenCalledWith(ID);
  });

  it('sets volume and toggles mute of a known sink only', () => {
    const { result } = setup();
    act(() => result.current.handleSetVolume(ID, 'speaker', 70));
    expect(fakeLink.mock('sendSetVolume')).toHaveBeenCalledWith(ID, 'speaker', 70);
    expect(result.current.volumeSinks.get(ID)?.find((s) => s.name === 'speaker')?.volume).toBe(70);
    expect(result.current.volumeSinks.get(ID)?.find((s) => s.name === 'hdmi')?.volume).toBe(5);

    act(() => result.current.handleSetVolume('other', 'x', 1));
    expect(result.current.volumeSinks.get('other')).toEqual([]);

    act(() => result.current.handleToggleMute(ID, 'hdmi'));
    expect(fakeLink.mock('sendSetMute')).toHaveBeenCalledWith(ID, 'hdmi', false);
    act(() => result.current.handleToggleMute(ID, 'nope'));
    expect(fakeLink.mock('sendSetMute')).toHaveBeenCalledTimes(1);
  });
});

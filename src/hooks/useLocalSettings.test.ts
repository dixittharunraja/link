// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { fakeLink, LOCAL_IDENTITY } from '../test/fakeLink';
import { getToasts } from '../utils/toast';
import { useLocalSettings } from './useLocalSettings';

function setup() {
  const addLog = vi.fn();
  const showInfo = vi.fn();
  return { addLog, showInfo, ...renderHook(() => useLocalSettings(addLog, showInfo)) };
}

const lastToast = () => getToasts().at(-1)?.message ?? '';

describe('useLocalSettings', () => {
  it('loads identity and settings at startup', async () => {
    fakeLink.mock('getVisibility').mockResolvedValue(false);
    fakeLink.mock('getScreensaverInhibitEnabled').mockResolvedValue(true);
    fakeLink.mock('getOpenAtLogin').mockResolvedValue(true);
    fakeLink.mock('getCommands').mockResolvedValue({ b: { name: 'Backup', command: 'b.sh' } });
    const { result, addLog } = setup();
    expect(result.current.localIdentity.deviceName).toBe('Loading...');
    await waitFor(() => expect(result.current.localIdentity.deviceName).toBe(LOCAL_IDENTITY.deviceName));
    await waitFor(() => expect(result.current.commands).toEqual({ b: { name: 'Backup', command: 'b.sh' } }));
    expect(result.current.visibilityEnabled).toBe(false);
    expect(result.current.screensaverInhibitEnabled).toBe(true);
    expect(result.current.openAtLogin).toBe(true);
    expect(addLog).toHaveBeenCalledWith('Identity loaded: This PC');
  });

  it('logs startup failures and toasts a failed command list', async () => {
    fakeLink.mock('getIdentity').mockRejectedValue(new Error('id'));
    fakeLink.mock('getVisibility').mockRejectedValue(new Error('vis'));
    fakeLink.mock('getScreensaverInhibitEnabled').mockRejectedValue(new Error('x'));
    fakeLink.mock('getOpenAtLogin').mockRejectedValue(new Error('x'));
    fakeLink.mock('getCommands').mockRejectedValue(new Error('cmds'));
    const { addLog } = setup();
    await waitFor(() => {
      expect(addLog).toHaveBeenCalledWith('Failed to load identity: id');
      expect(addLog).toHaveBeenCalledWith('Failed to fetch visibility: vis');
      expect(addLog).toHaveBeenCalledWith('Failed to load commands: cmds');
    });
    expect(lastToast()).toContain('cmds');
  });

  it('follows identity updates and renames from a peer', async () => {
    const { result } = setup();
    await waitFor(() => expect(fakeLink.listenerCount('onLocalIdentityUpdated')).toBe(1));
    act(() => fakeLink.emit('onLocalIdentityUpdated', { deviceId: 'local-device', deviceName: 'This PC', ipAddress: '10.1.1.1', ipAddresses: ['10.1.1.1'] }));
    expect(result.current.localIdentity.ipAddress).toBe('10.1.1.1');
    act(() => fakeLink.emit('onOwnDeviceRenamed', 'Studio'));
    expect(result.current.localIdentity.deviceName).toBe('Studio');
  });

  it('renames this device with the name the core saved, and explains a failure', async () => {
    fakeLink.mock('renameDevice').mockResolvedValueOnce('Desk (trimmed)');
    const { result, showInfo } = setup();
    await act(() => result.current.handleRename('  Desk (trimmed)  '));
    expect(result.current.localIdentity.deviceName).toBe('Desk (trimmed)');
    fakeLink.mock('renameDevice').mockRejectedValueOnce(new Error('too long'));
    await act(() => result.current.handleRename('x'.repeat(200)));
    expect(showInfo).toHaveBeenCalledWith('Rename failed', 'too long');
  });

  it.each([
    ['handleVisibilityToggle', 'setVisibility', 'visibilityEnabled', 'Discovery Visibility set to: false'],
    ['handleScreensaverInhibitToggle', 'setScreensaverInhibitEnabled', 'screensaverInhibitEnabled', 'Screensaver Inhibit set to: false'],
    ['handleOpenAtLoginToggle', 'setOpenAtLogin', 'openAtLogin', 'Open on Startup set to: false'],
  ] as const)('%s saves the switch and toasts when saving fails', async (handler, method, field, log) => {
    const { result, addLog } = setup();
    await waitFor(() => expect(result.current.localIdentity.deviceId).toBe('local-device'));
    act(() => result.current[handler](false));
    expect(result.current[field]).toBe(false);
    expect(fakeLink.mock(method)).toHaveBeenCalledWith(false);
    await waitFor(() => expect(addLog).toHaveBeenCalledWith(log));

    fakeLink.mock(method).mockRejectedValueOnce(new Error(`${method} failed`));
    act(() => result.current[handler](true));
    await waitFor(() => expect(lastToast()).toContain(`${method} failed`));
  });

  it('shows a command only once it is saved, and keeps the form when it is declined', async () => {
    const { result } = setup();
    fakeLink.mock('setCommand').mockResolvedValueOnce({ b: { name: 'Backup', command: 'b.sh' } });
    let saved = false;
    await act(async () => {
      saved = await result.current.handleAddCommand('b', 'Backup', 'b.sh');
    });
    expect(saved).toBe(true);
    expect(result.current.commands).toHaveProperty('b');

    fakeLink.mock('setCommand').mockRejectedValueOnce(new Error('Not saved'));
    await act(async () => {
      saved = await result.current.handleAddCommand('c', 'Clean', 'rm');
    });
    expect(saved).toBe(false);
    expect(result.current.commands).not.toHaveProperty('c');
    expect(lastToast()).toContain('Not saved');
  });

  it('removes a command, and toasts when that fails', async () => {
    fakeLink.mock('getCommands').mockResolvedValue({ b: { name: 'Backup', command: 'b.sh' } });
    const { result, addLog } = setup();
    await waitFor(() => expect(result.current.commands).toHaveProperty('b'));
    fakeLink.mock('removeCommand').mockResolvedValueOnce({});
    act(() => result.current.handleRemoveCommand('b'));
    await waitFor(() => expect(result.current.commands).toEqual({}));
    expect(addLog).toHaveBeenCalledWith('Removed command: b');

    fakeLink.mock('removeCommand').mockRejectedValueOnce(new Error('locked'));
    act(() => result.current.handleRemoveCommand('b'));
    await waitFor(() => expect(lastToast()).toContain('locked'));
  });
});

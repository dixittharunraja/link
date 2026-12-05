// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { fakeLink } from '../test/fakeLink';
import { useMobilePermissions } from './useMobilePermissions';

function grantSome() {
  fakeLink.mock('checkPermissions').mockResolvedValue({
    phoneState: 'granted', contacts: 'denied', notifications: 'granted', microphone: 'granted', location: 'denied',
  });
  fakeLink.mock('checkNotificationAccess').mockResolvedValue({ enabled: true });
  fakeLink.mock('checkAllFilesAccess').mockResolvedValue({ enabled: false });
  fakeLink.mock('checkDndPermission').mockResolvedValue({ granted: true });
  fakeLink.mock('isBatteryOptimizationIgnored').mockResolvedValue({ isIgnoring: true });
  fakeLink.mock('checkAccessibility').mockResolvedValue({ enabled: false });
  fakeLink.mock('checkOverlayPermission').mockResolvedValue({ enabled: true });
}

function setup() {
  const addLog = vi.fn();
  return { addLog, ...renderHook(() => useMobilePermissions(addLog)) };
}

describe('useMobilePermissions', () => {
  it('does nothing on the desktop', async () => {
    const { result } = setup();
    await act(() => result.current.updatePermissionsUI());
    await act(() => result.current.handleRequestMobilePermission('microphone'));
    expect(fakeLink.mock('checkPermissions')).not.toHaveBeenCalled();
    expect(result.current.mobilePermissions.microphone).toBe('denied');
    expect(document.body.classList.contains('mobile-app')).toBe(false);
  });

  it('reads every permission on a phone at startup', async () => {
    fakeLink.setMobile(true);
    grantSome();
    const { result } = setup();
    await waitFor(() => expect(result.current.mobilePermissions.phoneState).toBe('granted'));
    expect(result.current.mobilePermissions).toEqual({
      phoneState: 'granted', contacts: 'denied', notifications: 'granted', notificationsSend: 'granted',
      microphone: 'granted', location: 'denied', allFiles: 'denied', dnd: 'granted', batteryOpt: 'granted',
      accessibility: 'denied', overlay: 'granted',
    });
    expect(document.body.classList.contains('mobile-app')).toBe(true);
  });

  it('re-checks on focus, on becoming visible and on resume', async () => {
    fakeLink.setMobile(true);
    const { addLog } = setup();
    await waitFor(() => expect(fakeLink.mock('checkPermissions')).toHaveBeenCalledTimes(1));
    act(() => window.dispatchEvent(new Event('focus')));
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    act(() => fakeLink.emit('onAppResumed'));
    await waitFor(() => expect(fakeLink.mock('checkPermissions')).toHaveBeenCalledTimes(4));
    expect(addLog).toHaveBeenCalledWith('App resumed from background. Syncing permissions...');
  });

  it('logs a failed check', async () => {
    fakeLink.setMobile(true);
    fakeLink.mock('checkPermissions').mockRejectedValue(new Error('binder died'));
    const { addLog } = setup();
    await waitFor(() => expect(addLog).toHaveBeenCalledWith('Failed to check permissions: binder died'));
  });

  it('asks Android for a permission, then re-checks', async () => {
    fakeLink.setMobile(true);
    const { result } = setup();
    await waitFor(() => expect(fakeLink.mock('checkPermissions')).toHaveBeenCalledTimes(1));
    await act(() => result.current.handleRequestMobilePermission('microphone'));
    expect(fakeLink.mock('requestMobilePermission')).toHaveBeenCalled();
    await waitFor(() => expect(fakeLink.mock('checkPermissions')).toHaveBeenCalledTimes(2));
  });

  it('logs a failed request', async () => {
    fakeLink.setMobile(true);
    fakeLink.mock('requestMobilePermission').mockRejectedValue(new Error('no activity'));
    const { result, addLog } = setup();
    await act(() => result.current.handleRequestMobilePermission('microphone'));
    expect(addLog).toHaveBeenCalledWith('Permission request failed for microphone: no activity');
  });
});

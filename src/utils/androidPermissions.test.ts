// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { isAndroidPermissionGranted, requestAndroidPermission } from './androidPermissions';
import { fakeLink } from '../test/fakeLink';

describe('isAndroidPermissionGranted', () => {
  it('is always true off Android', async () => {
    expect(await isAndroidPermissionGranted('microphone')).toBe(true);
    expect(fakeLink.mock('checkPermissions')).not.toHaveBeenCalled();
  });

  it('reads runtime permissions, mapping notificationsSend to notifications', async () => {
    fakeLink.setMobile(true);
    fakeLink.mock('checkPermissions').mockResolvedValue({ microphone: 'granted', notifications: 'denied', location: 'granted' });
    expect(await isAndroidPermissionGranted('microphone')).toBe(true);
    expect(await isAndroidPermissionGranted('notificationsSend')).toBe(false);
    expect(await isAndroidPermissionGranted('contacts')).toBe(false);
  });

  it('reads each special access from its own check', async () => {
    fakeLink.setMobile(true);
    fakeLink.mock('checkNotificationAccess').mockResolvedValue({ enabled: true });
    fakeLink.mock('checkAllFilesAccess').mockResolvedValue({ enabled: true });
    fakeLink.mock('checkDndPermission').mockResolvedValue({ granted: true });
    fakeLink.mock('isBatteryOptimizationIgnored').mockResolvedValue({ isIgnoring: true });
    fakeLink.mock('checkAccessibility').mockResolvedValue({ enabled: false });
    fakeLink.mock('checkOverlayPermission').mockResolvedValue({ enabled: true });
    expect(await isAndroidPermissionGranted('notifications')).toBe(true);
    expect(await isAndroidPermissionGranted('notificationAccess')).toBe(true);
    expect(await isAndroidPermissionGranted('allFiles')).toBe(true);
    expect(await isAndroidPermissionGranted('dnd')).toBe(true);
    expect(await isAndroidPermissionGranted('batteryOpt')).toBe(true);
    expect(await isAndroidPermissionGranted('accessibility')).toBe(false);
    expect(await isAndroidPermissionGranted('overlay')).toBe(true);
    expect(await isAndroidPermissionGranted('somethingElse')).toBe(true);
  });
});

describe('requestAndroidPermission', () => {
  it('does nothing off Android', async () => {
    await requestAndroidPermission('microphone');
    expect(fakeLink.mock('requestMobilePermission')).not.toHaveBeenCalled();
  });

  it('asks for runtime permissions and refreshes location access after a location request', async () => {
    fakeLink.setMobile(true);
    await requestAndroidPermission('notificationsSend');
    expect(fakeLink.mock('requestMobilePermission')).toHaveBeenCalledWith('notifications');
    await requestAndroidPermission('location');
    expect(fakeLink.mock('requestMobilePermission')).toHaveBeenLastCalledWith('location');
    expect(fakeLink.mock('refreshLocationAccess')).toHaveBeenCalledTimes(1);
  });

  it('opens the app settings for an already granted runtime permission', async () => {
    fakeLink.setMobile(true);
    await requestAndroidPermission('microphone', true);
    expect(fakeLink.mock('openAppSettings')).toHaveBeenCalled();
    expect(fakeLink.mock('requestMobilePermission')).not.toHaveBeenCalled();
  });

  it('opens the matching settings page for special access', async () => {
    fakeLink.setMobile(true);
    const cases = [
      ['notifications', 'requestNotificationAccess'],
      ['notificationAccess', 'requestNotificationAccess'],
      ['allFiles', 'requestAllFilesAccess'],
      ['dnd', 'requestDndPermission'],
      ['batteryOpt', 'requestIgnoreBatteryOptimizations'],
      ['accessibility', 'requestAccessibility'],
      ['overlay', 'requestOverlayPermission'],
    ] as const;
    for (const [key, method] of cases) {
      await requestAndroidPermission(key);
      expect(fakeLink.mock(method)).toHaveBeenCalled();
    }
    await expect(requestAndroidPermission('unknown')).resolves.toBeUndefined();
  });
});

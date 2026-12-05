// Asking for and checking this phone's Android permissions, one key at a time. Shared by Settings (the
// permission list), onboarding and the features that ask in context (see permissionPrompt.ts).
import { link } from '../bridge/link';

const linkApi = () => link;

const RUNTIME_KEYS = new Set(['phoneState', 'contacts', 'notificationsSend', 'microphone', 'location', 'backgroundLocation']);

/** Whether `key` is granted on this phone; true off Android, where there is nothing to grant. */
export async function isAndroidPermissionGranted(key: string): Promise<boolean> {
  const api = linkApi();
  if (!api.isMobile) return true;
  if (RUNTIME_KEYS.has(key)) {
    const perms = await api.checkPermissions();
    const value = key === 'notificationsSend' ? perms.notifications : perms[key];
    return value === 'granted';
  }
  switch (key) {
    case 'notifications':
    case 'notificationAccess':
      return (await api.checkNotificationAccess()).enabled;
    case 'allFiles':
      return (await api.checkAllFilesAccess()).enabled;
    case 'dnd':
      return (await api.checkDndPermission()).granted;
    case 'batteryOpt':
      return (await api.isBatteryOptimizationIgnored()).isIgnoring;
    case 'accessibility':
      return (await api.checkAccessibility()).enabled;
    case 'overlay':
      return (await api.checkOverlayPermission()).enabled;
    default:
      return true;
  }
}

/**
 * Asks Android for `key`: the system dialog for runtime permissions, or the matching system Settings page
 * for special access. `granted` says it is already granted, in which case the app's Settings page opens
 * instead (a granted runtime permission can only be revoked there).
 */
export async function requestAndroidPermission(key: string, granted = false): Promise<void> {
  const api = linkApi();
  if (!api.isMobile) return;
  if (RUNTIME_KEYS.has(key)) {
    if (granted) {
      await api.openAppSettings();
      return;
    }
    await api.requestMobilePermission(key === 'notificationsSend' ? 'notifications' : key);
    // Once granted, the background service declares the location type so Locate works with Link closed.
    if (key === 'location') await api.refreshLocationAccess();
    return;
  }
  switch (key) {
    case 'notifications':
    case 'notificationAccess':
      await api.requestNotificationAccess();
      break;
    case 'allFiles':
      await api.requestAllFilesAccess();
      break;
    case 'dnd':
      await api.requestDndPermission();
      break;
    case 'batteryOpt':
      await api.requestIgnoreBatteryOptimizations();
      break;
    case 'accessibility':
      await api.requestAccessibility();
      break;
    case 'overlay':
      await api.requestOverlayPermission();
      break;
    default:
      break;
  }
}

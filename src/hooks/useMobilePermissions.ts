import { useCallback, useEffect, useState } from 'react';
import { errorMessage } from '../utils/errors';
import { collectSubscriptions } from '../utils/subscriptions';
import { requestAndroidPermission } from '../utils/androidPermissions';
import { link as linkApi } from '../bridge/link';


const INITIAL_PERMISSIONS: Record<string, string> = {
  phoneState: 'denied',
  contacts: 'denied',
  notifications: 'denied',
  notificationAccess: 'denied',
  notificationsSend: 'denied',
  microphone: 'denied',
  location: 'denied',
  allFiles: 'denied',
  dnd: 'denied',
  batteryOpt: 'denied',
  accessibility: 'denied',
  overlay: 'denied',
};

/**
 * This phone's own Android permissions as shown in Settings and onboarding, re-checked whenever the app
 * comes back to the foreground (the user may have changed them in the system Settings app).
 */
export function useMobilePermissions(addLog: (msg: string) => void) {
  const [mobilePermissions, setMobilePermissions] = useState<Record<string, string>>(INITIAL_PERMISSIONS);

  // Never rejects (a failed check is only logged), so the listeners below fire it without waiting.
  const updatePermissionsUI = useCallback(async () => {
    if (!linkApi.isMobile) return;
    try {
      const perms = await linkApi.checkPermissions();
      const notifStatus = await linkApi.checkNotificationAccess();
      const allFilesStatus = await linkApi.checkAllFilesAccess();
      const dndStatus = await linkApi.checkDndPermission();
      const batteryStatus = await linkApi.isBatteryOptimizationIgnored();
      const accessibilityStatus = await linkApi.checkAccessibility();
      const overlayStatus = await linkApi.checkOverlayPermission();

      setMobilePermissions({
        phoneState: perms.phoneState,
        contacts: perms.contacts,
        notifications: notifStatus.enabled ? 'granted' : 'denied',
        notificationsSend: perms.notifications,
        microphone: perms.microphone,
        // Locate: not asked on a TV, which nobody locates (see SettingsTab's TV_HIDDEN_PERMISSIONS).
        location: perms.location,
        allFiles: allFilesStatus.enabled ? 'granted' : 'denied',
        dnd: dndStatus.granted ? 'granted' : 'denied',
        batteryOpt: batteryStatus.isIgnoring ? 'granted' : 'denied',
        accessibility: accessibilityStatus.enabled ? 'granted' : 'denied',
        overlay: overlayStatus.enabled ? 'granted' : 'denied',
      });
    } catch (e) {
      addLog('Failed to check permissions: ' + errorMessage(e));
    }
  }, [addLog]);

  const handleRequestMobilePermission = async (key: string) => {
    if (!linkApi.isMobile) return;
    try {
      await requestAndroidPermission(key, mobilePermissions[key] === 'granted');
      await updatePermissionsUI();
    } catch (err) {
      addLog(`Permission request failed for ${key}: ${errorMessage(err)}`);
    }
  };

  useEffect(() => {
    const [events, unsubscribeAll] = collectSubscriptions(linkApi);

    const handleFocus = () => {
      void updatePermissionsUI();
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void updatePermissionsUI();
      }
    };
    if (linkApi.isMobile) {
      document.body.classList.add('mobile-app');
      void updatePermissionsUI();
      window.addEventListener('focus', handleFocus);
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }

    events.onAppResumed?.(() => {
      addLog('App resumed from background. Syncing permissions...');
      void updatePermissionsUI();
    });

    return () => {
      unsubscribeAll();
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [addLog, updatePermissionsUI]);

  return { mobilePermissions, updatePermissionsUI, handleRequestMobilePermission };
}

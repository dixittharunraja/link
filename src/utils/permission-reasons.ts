// Permission request reasons - shown in onboarding and settings with info icons
import { t, type MessageKey } from '../i18n';

const PERMISSION_KEYS: readonly string[] = ['notificationsSend', 'notifications', 'notificationAccess', 'phoneState', 'contacts', 'allFiles', 'microphone', 'location', 'backgroundLocation', 'batteryOpt', 'accessibility', 'dnd', 'overlay'];

/** The title and reason of a permission, or undefined for a key that has none. */
export function permissionReason(key: string): { title: string; reason: string } | undefined {
  if (!PERMISSION_KEYS.includes(key)) return undefined;
  return { title: t(`common.perm.${key}.title` as MessageKey), reason: t(`common.perm.${key}.reason` as MessageKey) };
}

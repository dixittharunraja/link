import { PERMISSION_KEYS, type DevicePermissions, type PermissionKey } from '../types/link';

// The permission presets offered in the setup step after pairing. They must match core/permissions.rs
// (UNGATED_KEYS, RECOMMENDED_KEYS) and LinkPermissionRules.java exactly.

/** Simple controls, always allowed for a paired device and never shown as a switch. */
export const UNGATED_KEYS: readonly PermissionKey[] = ['lock', 'systemvolume', 'mpris', 'presenter', 'touchpad', 'flashlight', 'dnd'];

/** The everyday features: on with Recommended. File access, remote input and control, run command and the camera
 *  stay off until turned on. */
export const RECOMMENDED_KEYS: readonly PermissionKey[] = ['telephony', 'notification', 'notificationMirroring', 'clipboard', 'location', 'joystick'];

export type PermissionPreset = 'full' | 'recommended';

/** What a switch shows when nothing is stored for it: both apps treat a missing gated key as off. */
export function unsetPermission(key: PermissionKey): boolean {
  return UNGATED_KEYS.includes(key);
}

/** Every switch of one device under a preset. */
export function presetPermissions(preset: PermissionPreset): Record<PermissionKey, boolean> {
  const out = {} as Record<PermissionKey, boolean>;
  for (const key of PERMISSION_KEYS) {
    out[key] = preset === 'full' || UNGATED_KEYS.includes(key) || RECOMMENDED_KEYS.includes(key);
  }
  return out;
}

/** The whole permissions map with one device set to a preset. */
export function withPreset(all: DevicePermissions, deviceId: string, preset: PermissionPreset): DevicePermissions {
  return { ...all, [deviceId]: presetPermissions(preset) };
}

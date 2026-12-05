// In-context permission requests with a prominent disclosure: the first time a feature that needs a
// sensitive Android permission is turned on, Link explains what the permission is for and only then asks
// Android. Setup no longer asks for these up front (see OnboardingWizard).
import { isAndroidPermissionGranted, requestAndroidPermission } from './androidPermissions';
import { appendLog } from './logStore';
import { errorMessage } from './errors';

export interface PendingDisclosure {
  key: string;
  resolve: (accepted: boolean) => void;
}

let pending: PendingDisclosure | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const l of listeners) l();
}

export function subscribeDisclosure(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getDisclosure(): PendingDisclosure | null {
  return pending;
}

/** Called by the disclosure dialog with the user's answer. */
export function answerDisclosure(accepted: boolean): void {
  const current = pending;
  pending = null;
  emit();
  current?.resolve(accepted);
}

function showDisclosure(key: string): Promise<boolean> {
  // A second request while one is open replaces it; the first counts as declined.
  pending?.resolve(false);
  return new Promise<boolean>((resolve) => {
    pending = { key, resolve };
    emit();
  });
}

/**
 * Makes sure `key` is granted before a feature that needs it starts. Off Android, or when already granted,
 * it resolves true at once. Otherwise it shows the disclosure; if the user continues, Android is asked.
 * Resolves whether the feature may go ahead (special-access pages return before the user decides, so the
 * caller should treat true as "asked", and the feature re-checks on its own when it runs).
 */
export async function ensureAndroidPermission(key: string): Promise<boolean> {
  try {
    if (await isAndroidPermissionGranted(key)) return true;
  } catch (err) {
    appendLog(`Could not check permission ${key}: ${errorMessage(err)}`);
  }
  if (!(await showDisclosure(key))) return false;
  try {
    await requestAndroidPermission(key);
    return true;
  } catch (err) {
    appendLog(`Permission request failed for ${key}: ${errorMessage(err)}`);
    return false;
  }
}

import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import type { DevicePermissions } from '../types/link';
import { link } from '../bridge/link';
import { withPreset } from '../utils/permissionPresets';
import { errorMessage } from '../utils/errors';

/**
 * The setup step after pairing: for each device whose step is due (paired here, or introduced by the pool and
 * seen here for the first time), its permission switches open at once, set to Recommended, one device at a
 * time. Closing the list answers the step, so closing it untouched keeps Recommended. Due devices come from
 * the native side at startup and as they connect, so the list also opens after a restart until it is answered.
 */
export function usePermissionSetup(
  devicePermissions: DevicePermissions,
  setDevicePermissions: Dispatch<SetStateAction<DevicePermissions>>,
  addLog: (msg: string) => void,
) {
  const [queue, setQueue] = useState<string[]>([]);
  const permissionsRef = useRef(devicePermissions);
  permissionsRef.current = devicePermissions;
  // Devices already set to Recommended in this run, so a re-render does not undo a switch the user just moved.
  const started = useRef(new Set<string>());

  useEffect(() => {
    let alive = true;
    const add = (ids: string[]) => setQueue((q) => [...q, ...ids.filter((id) => !q.includes(id))]);
    link.getPermissionSetupPending().then(
      (ids) => { if (alive) add(ids); },
      () => { /* none known: the event below still brings each device as it connects */ },
    );
    const off = link.onPermissionSetupNeeded((id) => add([id]));
    return () => {
      alive = false;
      off();
    };
  }, []);

  const choosing = queue[0] ?? null;

  // The list opens on Recommended.
  useEffect(() => {
    if (!choosing || started.current.has(choosing)) return;
    started.current.add(choosing);
    const before = permissionsRef.current;
    const next = withPreset(before, choosing, 'recommended');
    setDevicePermissions(next);
    link.setPermissions(next).catch((err: unknown) => {
      // The device keeps what it had; the switches must say so.
      setDevicePermissions((current) => ({ ...current, [choosing]: before[choosing] ?? {} }));
      addLog(`Permissions not saved: ${errorMessage(err)}`);
    });
  }, [choosing, addLog, setDevicePermissions]);

  const doneChoosing = useCallback(() => {
    if (!choosing) return;
    setQueue((q) => q.filter((id) => id !== choosing));
    link.completePermissionSetup(choosing).catch((err: unknown) => addLog(`Permission setup not saved: ${errorMessage(err)}`));
  }, [choosing, addLog]);

  return { choosing, doneChoosing };
}

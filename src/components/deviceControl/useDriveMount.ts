import { useCallback, useEffect, useReducer } from 'react';
import type { LinkApi } from '../../types/link';
import { t } from '../../i18n';
import '../../i18n/en/control';
import { toast } from '../../utils/toast';
import { errorMessage } from '../../utils/errors';
import { link } from '../../bridge/link';

type MountConfig = Awaited<ReturnType<NonNullable<LinkApi['getDeviceMountConfig']>>>;

export interface DriveMountState {
  // The letter picked for this device; '' means the first free one.
  preferred: string;
  occupied: string[];
  letters: string[];
  listOpen: boolean;
  // A mount or unmount is in flight; the switch waits for it.
  busy: boolean;
}

export type DriveMountAction =
  | { type: 'config'; config: MountConfig }
  | { type: 'pick'; letter: string }
  | { type: 'list'; open: boolean }
  | { type: 'busy'; busy: boolean };

export const initialDriveMount: DriveMountState = { preferred: '', occupied: [], letters: [], listOpen: false, busy: false };

export function driveMountReducer(state: DriveMountState, action: DriveMountAction): DriveMountState {
  switch (action.type) {
    case 'config':
      return {
        ...state,
        preferred: action.config.preferredDriveLetter || '',
        occupied: action.config.occupiedLetters || [],
        letters: action.config.letters || [],
      };
    case 'pick':
      return { ...state, preferred: action.letter, listOpen: false };
    case 'list':
      return { ...state, listOpen: action.open };
    case 'busy':
      return { ...state, busy: action.busy };
  }
}

/** The letters offered for a device: the free ones, plus the one it uses now. */
export function selectableLetters(state: DriveMountState, current: string): string[] {
  return state.letters.filter((letter) => !state.occupied.includes(letter) || letter === current);
}

/**
 * Mounting a phone as a drive on this PC: its preferred letter, the letters free for it, and the
 * mount switch.
 */
export function useDriveMount(deviceId: string, mounted: boolean) {
  const [state, dispatch] = useReducer(driveMountReducer, initialDriveMount);

  useEffect(() => {
    let current = true;
    link.getDeviceMountConfig(deviceId)
      .then((config) => {
        if (current && config) dispatch({ type: 'config', config });
      })
      // Without the list the picker offers only "Automatic", which still works.
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [deviceId]);

  const { preferred } = state;
  const chooseLetter = useCallback(async (letter: string) => {
    dispatch({ type: 'pick', letter });
    try {
      await link.setDeviceMountLetter(deviceId, letter);
      const config = await link.getDeviceMountConfig(deviceId);
      if (config) dispatch({ type: 'config', config });
    } catch (err) {
      // Show the letter that is still in use, not the one that failed.
      dispatch({ type: 'pick', letter: preferred });
      toast.error(t('devices.panel.letterFailed', { reason: errorMessage(err) }));
    }
  }, [deviceId, preferred]);

  const toggleMount = useCallback(async () => {
    dispatch({ type: 'busy', busy: true });
    try {
      if (mounted) await link.fsUnmountDevice(deviceId);
      else await link.fsMountDevice(deviceId);
    } catch (err) {
      toast.error(t(mounted ? 'devices.panel.unmountFailed' : 'devices.panel.mountFailed', { reason: errorMessage(err) }));
    } finally {
      dispatch({ type: 'busy', busy: false });
    }
  }, [deviceId, mounted]);

  const setListOpen = useCallback((open: boolean) => dispatch({ type: 'list', open }), []);

  return { state, chooseLetter, toggleMount, setListOpen };
}

import { useCallback, useEffect, useReducer } from 'react';
import { t } from '../../i18n';
import { errorMessage } from '../../utils/errors';
import { link } from '../../bridge/link';
import '../../i18n/en/tools';
import '../../i18n/en/joystick';

/** The phone side of a joystick session: connecting to a host, the PIN step, and why it ended. */
export interface ConnectionState {
  /** The host being connected to or controlled; null when idle. */
  activeHost: string | null;
  connecting: boolean;
  phase: 'connecting' | 'waiting-pin';
  pin: string | null;
  error: string | null;
}

export type ConnectionAction =
  | { type: 'connect'; host: string }
  | { type: 'pinRequired'; pin: string }
  | { type: 'accepted' }
  /** The session failed or ended without the user leaving; `error` says why. `host` ties a late
   *  failure to the attempt it belongs to. */
  | { type: 'failed'; error: string; host?: string }
  | { type: 'left' };

export const initialConnection: ConnectionState = { activeHost: null, connecting: false, phase: 'connecting', pin: null, error: null };

export function connectionReducer(state: ConnectionState, action: ConnectionAction): ConnectionState {
  switch (action.type) {
    case 'connect':
      return { activeHost: action.host, connecting: true, phase: 'connecting', pin: null, error: null };
    case 'pinRequired':
      return { ...state, pin: action.pin, phase: 'waiting-pin' };
    case 'accepted':
      return { ...state, connecting: false, pin: null, phase: 'connecting' };
    case 'failed':
      // A late failure for a host the user already left (or replaced) changes nothing.
      if (action.host !== undefined && action.host !== state.activeHost) return state;
      return { ...state, activeHost: null, connecting: false, pin: null, phase: 'connecting', error: action.error };
    case 'left':
      return { ...state, activeHost: null, connecting: false, pin: null, phase: 'connecting' };
  }
}

/** Why the host refused a hello, from its error code. */
export function helloErrorText(error: string | null): string {
  switch (error) {
    case 'slots_full': return t('joystick.err.slotsFull');
    case 'driver_missing': return t('joystick.err.driverMissing');
    case 'rejected by host':
    case 'blocked': return t('tools.rejectedByHost');
    case 'kicked': return t('tools.removedByHost');
    default: return t('joystick.err.connectFailed');
  }
}

/** Why a running session ended, from the reason JoystickOverlay reports. */
export function disconnectText(reason: string): string {
  switch (reason) {
    case 'kicked': return t('tools.removedByHost');
    case 'blocked': return t('tools.rejectedByHost');
    case 'host_error': return t('tools.joy.hostDriverFailed');
    case 'connection_lost':
    case 'timeout': return t('tools.connectionLost');
    default: return t('tools.disconnectedFromHost');
  }
}

/** Connects this device to a joystick host by IP and follows the handshake. */
export function useJoystickConnection(deviceName: string | undefined) {
  const linkApi = link;
  const [state, dispatch] = useReducer(connectionReducer, initialConnection);

  useEffect(() => {
    const unsubPin = linkApi.onJoystickPinRequired((pin: string) => dispatch({ type: 'pinRequired', pin }));
    const unsubAck = linkApi.onJoystickHelloAck((ok: boolean, _padIndex: number | null, error: string | null) => {
      dispatch(ok ? { type: 'accepted' } : { type: 'failed', error: helloErrorText(error) });
    });
    return () => {
      unsubPin?.();
      unsubAck?.();
    };
  }, [linkApi]);

  const connect = useCallback((host: string) => {
    const target = host.trim();
    if (!target) return;
    dispatch({ type: 'connect', host: target });
    // Without this the "Connecting" card would wait forever for an ack that cannot come.
    Promise.resolve(linkApi.sendJoystickHello(target, deviceName || t('joystick.defaultPlayerName')))
      .catch((err: unknown) => dispatch({ type: 'failed', host: target, error: t('joystick.err.hello', { reason: errorMessage(err) }) }));
  }, [linkApi, deviceName]);

  const { activeHost } = state;
  const disconnect = useCallback(() => {
    // Best effort: the host also drops a pad whose pings stop, so a lost goodbye is harmless.
    if (activeHost) Promise.resolve(linkApi.sendJoystickBye(activeHost)).catch(() => {});
    dispatch({ type: 'left' });
  }, [linkApi, activeHost]);

  const onDisconnected = useCallback((reason: string) => {
    dispatch({ type: 'failed', error: disconnectText(reason) });
  }, []);

  return { ...state, connect, disconnect, onDisconnected };
}

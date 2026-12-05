import type { MessageKey } from '../../i18n';
import type { RemoteControlSignal } from '../../types/link';

export type ConnectionState = 'connecting' | 'connected' | 'reconnecting' | 'disconnected';

/** What the viewer shows about its stream. They change together, so one reducer owns them. */
export interface StreamState {
  connection: ConnectionState;
  /** Why the stream is down, shown in place of the waiting message. */
  error: MessageKey | null;
  /** Bumped to tear the WebRTC connection down and ask the host again. */
  attempt: number;
}

export type StreamAction =
  | { type: 'restart' }
  | { type: 'connected' }
  | { type: 'failed'; error: MessageKey }
  | { type: 'hostLost' }
  | { type: 'hostBack' };

export const initialStreamState: StreamState = { connection: 'connecting', error: null, attempt: 0 };

export function streamReducer(state: StreamState, action: StreamAction): StreamState {
  switch (action.type) {
    case 'restart':
      return { connection: 'reconnecting', error: null, attempt: state.attempt + 1 };
    case 'connected':
      return state.connection === 'connected' ? state : { ...state, connection: 'connected' };
    case 'failed':
      return { ...state, connection: 'disconnected', error: action.error };
    case 'hostLost':
      return { ...state, connection: 'reconnecting' };
    case 'hostBack':
      return { ...state, connection: 'connecting', error: null };
  }
}

/** The screen label for each connection state. */
export const CONNECTION_LABELS: Record<ConnectionState, MessageKey> = {
  connecting: 'tools.state.connecting',
  connected: 'tools.state.connected',
  reconnecting: 'tools.state.reconnecting',
  disconnected: 'tools.state.disconnected',
};

/** Host refusals that end the stream for good, with the reason shown for each. */
export const REFUSALS: Partial<Record<string, MessageKey>> = {
  no_second_screen: 'remote.view.noSecondScreen',
  denied: 'remote.view.denied',
};

/**
 * The signal to send the host. A request also says which screen is wanted (a second-screen viewer asks for
 * the PC's extra monitor) and how many pixels this screen has, so the host sends exactly that much detail:
 * less looks soft, more only costs time.
 */
export function outgoingSignal(
  signal: RemoteControlSignal,
  secondScreen: boolean,
  screen: { width: number; height: number; ratio: number },
): RemoteControlSignal {
  if (signal.type !== 'request') return signal;
  return {
    ...signal,
    ...(secondScreen ? { display: 'extended' } : {}),
    viewport: { width: Math.round(screen.width * screen.ratio), height: Math.round(screen.height * screen.ratio) },
  };
}

import type { DiscoveredSession, GuestJoinPhase, Member, PendingGuest } from './walkieTypes';

/** What the Walkie Talkie screen shows. The live session (peer connections, audio graph) lives in refs in
 *  useWalkieSession; this is only the part that renders. */
export interface WalkieState {
  inSession: boolean;
  isCoordinator: boolean;
  members: Member[];
  /** Sessions paired devices announced, by coordinator device id. */
  discovered: Map<string, DiscoveredSession>;
  muted: boolean;
  /** Join and host errors are kept apart: the idle screen shows both panels at once, and each error
   *  belongs under the panel it came from. */
  error: string | null;
  hostError: string | null;
  /** Host side: guests that connected by IP and are waiting for Accept or Reject on the PIN. */
  pendingGuests: PendingGuest[];
  /** Guest side: joining another device's session by IP. */
  guestJoinPhase: GuestJoinPhase;
  pin: string | null;
}

export type WalkieAction =
  | { type: 'hosting' }
  | { type: 'joining' }
  | { type: 'joinAccepted'; members: Member[] }
  | { type: 'members'; members: Member[] }
  | { type: 'discovered'; deviceId: string; session: DiscoveredSession }
  | { type: 'undiscovered'; deviceId: string }
  | { type: 'ended' }
  | { type: 'error'; message: string | null }
  | { type: 'hostError'; message: string | null }
  | { type: 'phase'; phase: GuestJoinPhase }
  | { type: 'pin'; pin: string }
  | { type: 'guestPending'; guest: PendingGuest }
  | { type: 'guestGone'; connId: string }
  | { type: 'guestsCleared' }
  | { type: 'muted'; muted: boolean };

export const initialWalkieState: WalkieState = {
  inSession: false,
  isCoordinator: false,
  members: [],
  discovered: new Map(),
  muted: false,
  error: null,
  hostError: null,
  pendingGuests: [],
  guestJoinPhase: 'idle',
  pin: null,
};

const withoutGuest = (guests: PendingGuest[], connId: string) => guests.filter((g) => g.connId !== connId);

export function walkieReducer(state: WalkieState, action: WalkieAction): WalkieState {
  switch (action.type) {
    case 'hosting':
      return { ...state, inSession: true, isCoordinator: true, members: [] };
    case 'joining':
      return { ...state, inSession: true, isCoordinator: false };
    case 'joinAccepted':
      return { ...state, inSession: true, guestJoinPhase: 'idle', members: action.members };
    case 'members':
      return { ...state, members: action.members };
    case 'discovered': {
      const discovered = new Map(state.discovered);
      discovered.set(action.deviceId, action.session);
      return { ...state, discovered };
    }
    case 'undiscovered': {
      if (!state.discovered.has(action.deviceId)) return state;
      const discovered = new Map(state.discovered);
      discovered.delete(action.deviceId);
      return { ...state, discovered };
    }
    case 'ended':
      return { ...state, inSession: false, isCoordinator: false, members: [], muted: false, pin: null, guestJoinPhase: 'idle' };
    case 'error':
      return { ...state, error: action.message };
    case 'hostError':
      return { ...state, hostError: action.message };
    case 'phase':
      return { ...state, guestJoinPhase: action.phase };
    case 'pin':
      return { ...state, pin: action.pin, guestJoinPhase: 'waiting-pin' };
    case 'guestPending':
      return { ...state, pendingGuests: [...withoutGuest(state.pendingGuests, action.guest.connId), action.guest] };
    case 'guestGone':
      return { ...state, pendingGuests: withoutGuest(state.pendingGuests, action.connId) };
    case 'guestsCleared':
      return { ...state, pendingGuests: [] };
    case 'muted':
      return { ...state, muted: action.muted };
  }
}

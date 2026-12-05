import { WalkieMixer } from './WalkieMixer';
import type { Member } from './walkieTypes';

/**
 * The running session's mutable parts. Native signal handlers are registered once and outlive renders, so
 * they read and write the session here rather than through React state, which would be a stale copy.
 */
export interface LiveSession {
  sessionId: string | null;
  isCoordinator: boolean;
  /** Mirrors the rendered member list, for handlers that run between renders. */
  members: Member[];
  localStream: MediaStream | null;
  /** A participant holds one connection, to the coordinator. The coordinator holds one per member
   *  (device id, or GUEST_PREFIX + connId for guests). */
  connections: Map<string, RTCPeerConnection>;
  /** Participant only: the coordinator's device id, or GUEST_LINK_ID for a guest join. */
  coordinatorId: string | null;
  /** A paired device asked for its session by address; its 'session-info' completes the join. */
  pendingTrustedJoin: string | null;
  /** Gives up on pendingTrustedJoin when the device is not hosting. */
  pendingTimer: ReturnType<typeof setTimeout> | undefined;
  mixer: WalkieMixer;
}

export function createLiveSession(): LiveSession {
  return {
    sessionId: null,
    isCoordinator: false,
    members: [],
    localStream: null,
    connections: new Map(),
    coordinatorId: null,
    pendingTrustedJoin: null,
    pendingTimer: undefined,
    mixer: new WalkieMixer(),
  };
}

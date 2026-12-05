import type { Dispatch } from 'react';
import type { WalkieTalkieBody } from '../../types/link';
import { t } from '../../i18n';
import { errorMessage } from '../../utils/errors';
import type { LiveSession } from './liveSession';
import { sendSignal, signalKind } from './transport';
import type { WalkieAction } from './walkieState';
import type { Member } from './walkieTypes';
import '../../i18n/en/walkie';

/** What the signal handlers need from the session hook. */
export interface SignalContext {
  live: LiveSession;
  localId: string;
  localName: string;
  dispatch: Dispatch<WalkieAction>;
  peerName: (deviceId: string) => string;
  setMembers: (members: Member[]) => void;
  isSessionFull: () => boolean;
  joinSession: (coordinatorId: string, sessionId: string) => Promise<void>;
  acceptJoiner: (deviceId: string, name: string) => Promise<void>;
  connectToCoordinator: (coordinatorId: string, offer: RTCSessionDescriptionInit) => Promise<void>;
  handleMemberGone: (deviceId: string, notifyOthers: boolean) => void;
  teardown: () => void;
}

type Handler = (ctx: SignalContext, from: string, body: WalkieTalkieBody) => void;

const HANDLERS = new Map<string, Handler>([
  ['session-query', ({ live, localName }, from) => {
    if (live.isCoordinator && live.sessionId) {
      void sendSignal(from, 'session-info', { sessionId: live.sessionId, name: localName });
    }
  }],
  ['session-info', ({ live, dispatch, peerName, joinSession }, from, body) => {
    const sessionId = body.sessionId;
    if (!sessionId) return;
    dispatch({ type: 'discovered', deviceId: from, session: { sessionId, name: body.name || peerName(from) } });
    if (live.pendingTrustedJoin === from) {
      live.pendingTrustedJoin = null;
      clearTimeout(live.pendingTimer);
      dispatch({ type: 'phase', phase: 'idle' });
      void joinSession(from, sessionId);
    }
  }],
  ['join-request', ({ live, dispatch, peerName, isSessionFull, acceptJoiner }, from, body) => {
    if (!live.isCoordinator || body.sessionId !== live.sessionId) {
      void sendSignal(from, 'join-rejected', { sessionId: body.sessionId, reason: 'not-found' });
      return;
    }
    if (isSessionFull()) {
      void sendSignal(from, 'join-rejected', { sessionId: body.sessionId, reason: 'full' });
      return;
    }
    // The sender's own name first: the peer list can lack an entry for a device that just connected.
    const name = body.name || peerName(from);
    acceptJoiner(from, name).catch((e: unknown) =>
      dispatch({ type: 'hostError', message: errorMessage(e, t('walkie.acceptFailed', { name })) }),
    );
  }],
  ['join-accepted', ({ live, localId, dispatch, setMembers, connectToCoordinator }, from, body) => {
    const { sessionId, sdp } = body;
    if (!sessionId || !sdp) return;
    if (live.sessionId && sessionId !== live.sessionId) return;
    live.sessionId = sessionId;
    const incoming = (body.members || []).filter((m: Member) => m.deviceId !== localId);
    setMembers(incoming);
    dispatch({ type: 'joinAccepted', members: incoming });
    connectToCoordinator(from, sdp).catch((e: unknown) =>
      dispatch({ type: 'error', message: errorMessage(e, t('walkie.joinFailed')) }),
    );
  }],
  ['join-rejected', ({ dispatch, teardown }, _from, body) => {
    dispatch({ type: 'error', message: body.reason === 'full' ? t('walkie.sessionFull') : t('walkie.sessionGone') });
    teardown();
  }],
  ['member-joined', ({ live, peerName, setMembers }, _from, body) => {
    const joinedId = body.deviceId;
    if (body.sessionId !== live.sessionId || !joinedId) return;
    if (live.members.some((m) => m.deviceId === joinedId)) return;
    setMembers([...live.members, { deviceId: joinedId, name: body.name || peerName(joinedId) }]);
  }],
  ['member-left', ({ live, setMembers }, _from, body) => {
    if (body.sessionId !== live.sessionId) return;
    setMembers(live.members.filter((m) => m.deviceId !== body.deviceId));
  }],
  ['leave', ({ live, handleMemberGone }, from, body) => {
    if (!live.isCoordinator || body.sessionId !== live.sessionId) return;
    handleMemberGone(from, true);
  }],
  ['session-ended', ({ live, dispatch, teardown }, from, body) => {
    dispatch({ type: 'undiscovered', deviceId: from });
    if (body.sessionId !== live.sessionId) return;
    teardown();
  }],
  ['rtc-answer', ({ live }, from, body) => {
    const pc = live.connections.get(from);
    // A late or duplicate answer is harmless to drop: the connection's own state reports a failure.
    if (pc && body.sdp) pc.setRemoteDescription(body.sdp).catch(() => {});
  }],
  ['rtc-ice', ({ live }, from, body) => {
    const pc = live.connections.get(from);
    if (pc && body.candidate) pc.addIceCandidate(new RTCIceCandidate(body.candidate)).catch(() => {});
  }],
]);

/** Single receiver for link.walkietalkie.* messages from all three transports. */
export function handleWalkieSignal(ctx: SignalContext, from: string, type: string, body: WalkieTalkieBody): void {
  HANDLERS.get(signalKind(type))?.(ctx, from, body);
}

import { useEffect, useReducer, useRef, useState } from 'react';
import { t } from '../../i18n';
import type { LinkApi } from '../../types/link';
import type { PeerDevice } from '../../types/peer';
import { errorMessage } from '../../utils/errors';
import { ensureAndroidPermission } from '../../utils/permissionPrompt';
import { toast } from '../../utils/toast';
import { addressCandidates, findPairedPeer, guestHostList } from './address';
import { createLiveSession } from './liveSession';
import { handleWalkieSignal, type SignalContext } from './signalHandlers';
import { broadcastSignal, sendSignal } from './transport';
import { useWalkieEvents, type WalkieEventHandlers } from './useWalkieEvents';
import { answerWithMic, createPeer, offerMix } from './walkieRtc';
import { initialWalkieState, walkieReducer } from './walkieState';
import { GUEST_LINK_ID, GUEST_PREFIX, MAX_PARTICIPANTS, guestConnId, isGuestId, type Member } from './walkieTypes';
import { link } from '../../bridge/link';
import '../../i18n/en/tools';
import '../../i18n/en/walkie';

/** How long a paired device typed by address has to say it is hosting. */
const TRUSTED_JOIN_TIMEOUT_MS = 5000;

const api = (): LinkApi => link;

type NativeCall = () => Promise<unknown> | undefined;

interface WalkieIdentity {
  deviceId: string;
  deviceName: string;
}

interface Options {
  peers: Map<string, PeerDevice>;
  localIdentity: WalkieIdentity;
  isMobile: boolean;
}

/**
 * The Walkie Talkie session: hosting, joining (paired, by address, or as a guest), the member list, the
 * mixing graph and the signaling that holds it together. The component only renders what this returns.
 */
export function useWalkieSession({ peers, localIdentity, isMobile }: Options) {
  const [state, dispatch] = useReducer(walkieReducer, initialWalkieState);
  const [volume, setVolumeState] = useState(1);
  const [joinIpInput, setJoinIpInput] = useState('');
  const [live] = useState(createLiveSession);
  // Signal handlers are registered once and outlive renders, so they read the identity from here;
  // a copy captured at mount can still be empty.
  const identityRef = useRef(localIdentity);
  identityRef.current = localIdentity;

  const peerName = (deviceId: string) => peers.get(deviceId)?.name || deviceId.slice(0, 8);
  const setError = (message: string | null) => dispatch({ type: 'error', message });
  const setHostError = (message: string | null) => dispatch({ type: 'hostError', message });

  const setMembers = (members: Member[]) => {
    live.members = members;
    dispatch({ type: 'members', members });
  };

  /** A host-side native action (accept, reject, kick, block); a failure is shown under the host panel. */
  const runHostAction = async (call: NativeCall) => {
    try {
      await call();
    } catch (e) {
      setHostError(t('walkie.actionFailed', { message: errorMessage(e) }));
    }
  };

  /** Closing the native side when the session ends; the panel is gone by then, so a failure is a toast. */
  const runClosingAction = async (call: NativeCall) => {
    try {
      await call();
    } catch (e) {
      toast.error(t('walkie.closeFailed', { message: errorMessage(e) }));
    }
  };

  const teardown = () => {
    clearTimeout(live.pendingTimer);
    for (const pc of live.connections.values()) pc.close();
    live.connections.clear();
    live.mixer.close();
    live.localStream?.getTracks().forEach((track) => track.stop());
    live.localStream = null;
    live.sessionId = null;
    live.isCoordinator = false;
    live.coordinatorId = null;
    // A join that was still waiting for the host's answer must not complete after being cancelled.
    live.pendingTrustedJoin = null;
    live.members = [];
    dispatch({ type: 'ended' });
  };

  /** The microphone is asked for here, the first time it is needed, with an explanation first. `onError`
   *  routes the failure to the panel (join or host) the caller belongs to. */
  const ensureLocalStream = async (onError: (message: string) => void): Promise<MediaStream | null> => {
    if (live.localStream) return live.localStream;
    try {
      if (isMobile && !(await ensureAndroidPermission('microphone'))) {
        onError(t('tools.walkie.micDeclined'));
        return null;
      }
      live.localStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      return live.localStream;
    } catch (e) {
      onError(t('walkie.micDenied', { message: errorMessage(e) }));
      return null;
    }
  };

  const startSession = async () => {
    setHostError(null);
    const mic = await ensureLocalStream(setHostError);
    if (!mic) return;
    live.mixer.startMic(mic);
    const sessionId = `${identityRef.current.deviceId}-${Date.now()}`;
    live.sessionId = sessionId;
    live.isCoordinator = true;
    live.members = [];
    dispatch({ type: 'hosting' });
    void broadcastSignal('session-info', { sessionId, name: identityRef.current.deviceName });
    // The guest listener runs for the whole session so guests can join by IP at any time.
    try {
      await api().startWalkieTalkieGuestListener();
    } catch (e) {
      setHostError(t('walkie.guestListenerFailed', { message: errorMessage(e) }));
    }
  };

  const joinSession = async (coordinatorId: string, sessionId: string) => {
    setError(null);
    if (!(await ensureLocalStream(setError))) return;
    live.sessionId = sessionId;
    live.isCoordinator = false;
    live.coordinatorId = coordinatorId;
    dispatch({ type: 'joining' });
    const delivered = await sendSignal(coordinatorId, 'join-request', { sessionId, name: identityRef.current.deviceName });
    if (!delivered && live.coordinatorId === coordinatorId) {
      teardown();
      setError(t('walkie.unreachable', { name: peerName(coordinatorId) }));
    }
  };

  /** Joins by IP as an unpaired guest. Both sides derive the PIN from the TLS certificates, and the
   *  host's Accept is the consent step: the host then sends join-accepted itself, so there is no
   *  separate join-request round trip. */
  const joinAsGuest = async (hosts: string) => {
    setError(null);
    if (!(await ensureLocalStream(setError))) return;
    dispatch({ type: 'phase', phase: 'connecting' });
    live.isCoordinator = false;
    live.coordinatorId = GUEST_LINK_ID;
    try {
      await api().joinWalkieTalkieGuest(hosts);
    } catch (e) {
      // Cancelled meanwhile: the failure is the cancel's own doing.
      if (live.coordinatorId !== GUEST_LINK_ID) return;
      teardown();
      setError(t('walkie.connectFailed', { message: errorMessage(e) }));
    }
  };

  /** Joining by address (scanned QR or typed IP): an address that belongs to a paired device joins its
   *  session over the trusted signal channel without a PIN; anything else joins as a guest. */
  const joinByAddress = (rawAddress: string) => {
    const hosts = guestHostList(rawAddress);
    if (!hosts) return;
    const candidates = addressCandidates(hosts);
    setJoinIpInput(candidates[0] ?? hosts);
    const peer = findPairedPeer(peers, candidates);
    if (!peer) {
      void joinAsGuest(hosts);
      return;
    }
    const known = state.discovered.get(peer.deviceId);
    if (known) {
      void joinSession(peer.deviceId, known.sessionId);
      return;
    }
    // Ask for the session; the 'session-info' handler completes the join, and the timer gives up if
    // the peer is not hosting.
    live.pendingTrustedJoin = peer.deviceId;
    dispatch({ type: 'phase', phase: 'connecting' });
    void sendSignal(peer.deviceId, 'session-query', {});
    clearTimeout(live.pendingTimer);
    live.pendingTimer = setTimeout(() => {
      if (live.pendingTrustedJoin !== peer.deviceId) return;
      live.pendingTrustedJoin = null;
      dispatch({ type: 'phase', phase: 'idle' });
      setError(t('walkie.noSessionOn', { name: peer.name }));
    }, TRUSTED_JOIN_TIMEOUT_MS);
  };

  /** Coordinator only: whether one more member would exceed MAX_PARTICIPANTS (members plus this device). */
  const isSessionFull = () => live.members.length + 1 >= MAX_PARTICIPANTS;

  /** Coordinator only: a member left, disconnected or its connection failed. */
  const handleMemberGone = (deviceId: string, notifyOthers: boolean) => {
    if (!live.members.some((m) => m.deviceId === deviceId)) return;
    live.mixer.removeMember(deviceId);
    live.connections.get(deviceId)?.close();
    live.connections.delete(deviceId);
    setMembers(live.members.filter((m) => m.deviceId !== deviceId));
    if (!notifyOthers) return;
    for (const m of live.members) void sendSignal(m.deviceId, 'member-left', { sessionId: live.sessionId, deviceId });
  };

  /** Coordinator: admits a joiner and wires them into everyone's mix. */
  const acceptJoiner = async (deviceId: string, name: string) => {
    const mix = live.mixer.addMember(deviceId);
    const pc = createPeer({
      onIce: (candidate) => void sendSignal(deviceId, 'rtc-ice', { sessionId: live.sessionId, candidate }),
      onStream: (stream) => live.mixer.memberVoice(deviceId, stream),
      onGone: () => handleMemberGone(deviceId, true),
    });
    live.connections.set(deviceId, pc);
    const sdp = await offerMix(pc, mix);
    const existing = live.members;
    const self = { deviceId: identityRef.current.deviceId, name: identityRef.current.deviceName };
    void sendSignal(deviceId, 'join-accepted', { sessionId: live.sessionId, members: [self, ...existing], sdp });
    for (const m of existing) void sendSignal(m.deviceId, 'member-joined', { sessionId: live.sessionId, deviceId, name });
    setMembers([...existing, { deviceId, name }]);
  };

  /** Participant: answers the coordinator's offer. */
  const connectToCoordinator = async (coordinatorId: string, offer: RTCSessionDescriptionInit) => {
    const pc = createPeer({
      onIce: (candidate) => void sendSignal(coordinatorId, 'rtc-ice', { sessionId: live.sessionId, candidate }),
      onStream: (stream) => live.mixer.playInbound(stream),
    });
    live.connections.set(coordinatorId, pc);
    const sdp = await answerWithMic(pc, offer, live.localStream);
    void sendSignal(coordinatorId, 'rtc-answer', { sessionId: live.sessionId, sdp });
  };

  /** Host side: Accept on a guest's PIN dialog, or a paired device admitted natively (`alreadyAdmitted`).
   *  Guests have no trust-store name, so the name they report in the PIN handshake is used, falling back
   *  to their IP. */
  const acceptGuestJoin = async (connId: string, remoteAddress: string, deviceName?: string, alreadyAdmitted = false) => {
    dispatch({ type: 'guestGone', connId });
    if (isSessionFull()) {
      // A paired device is admitted natively without a PIN, so it has to be closed rather than rejected.
      await runHostAction(() => (alreadyAdmitted ? api().kickWalkieTalkieGuest(connId) : api().rejectWalkieTalkieGuest(connId)));
      setHostError(t('walkie.hostFull'));
      return;
    }
    try {
      await api().acceptWalkieTalkieGuest(connId);
      await acceptJoiner(GUEST_PREFIX + connId, deviceName || t('walkie.guestName', { address: remoteAddress }));
    } catch (e) {
      setHostError(errorMessage(e, t('walkie.admitFailed')));
    }
  };

  const dismissGuest = (connId: string, call: NativeCall) => {
    dispatch({ type: 'guestGone', connId });
    void runHostAction(call);
  };
  const rejectGuestJoin = (connId: string) => dismissGuest(connId, () => api().rejectWalkieTalkieGuest(connId));
  const blockGuestJoin = (connId: string) => dismissGuest(connId, () => api().blockWalkieTalkieGuest(connId));

  /** Coordinator only: removes a participant, and with `block` also stops them rejoining (guests by IP,
   *  paired members by device id). Guest connections are closed outright; paired members share the
   *  trusted connection, which must stay open, so they receive a targeted 'session-ended' instead. */
  const removeMember = (m: Member, block: boolean) => {
    if (isGuestId(m.deviceId)) {
      const connId = guestConnId(m.deviceId);
      void runHostAction(() => (block ? api().blockWalkieTalkieGuest(connId) : api().kickWalkieTalkieGuest(connId)));
    } else {
      if (block) void runHostAction(() => api().blockWalkieTalkieMember(m.deviceId, m.name));
      void sendSignal(m.deviceId, 'session-ended', { sessionId: live.sessionId });
    }
    handleMemberGone(m.deviceId, true);
  };

  const leaveSession = () => {
    const sessionId = live.sessionId;
    if (live.isCoordinator) {
      void broadcastSignal('session-ended', { sessionId });
      for (const m of live.members) {
        if (isGuestId(m.deviceId)) void sendSignal(m.deviceId, 'session-ended', { sessionId });
      }
      void runClosingAction(() => api().stopWalkieTalkieGuestListener());
      dispatch({ type: 'guestsCleared' });
    } else if (live.coordinatorId === GUEST_LINK_ID) {
      void sendSignal(GUEST_LINK_ID, 'leave', { sessionId });
      void runClosingAction(() => api().leaveWalkieTalkieGuest());
    } else if (live.coordinatorId) {
      void sendSignal(live.coordinatorId, 'leave', { sessionId });
    }
    teardown();
  };

  const toggleMute = () => {
    const muted = !state.muted;
    dispatch({ type: 'muted', muted });
    live.localStream?.getAudioTracks().forEach((track) => (track.enabled = !muted));
  };

  const setVolume = (next: number) => {
    setVolumeState(next);
    live.mixer.setVolume(next);
  };

  const signalContext: SignalContext = {
    live,
    localId: localIdentity.deviceId,
    localName: localIdentity.deviceName,
    dispatch,
    peerName,
    setMembers,
    isSessionFull,
    joinSession,
    acceptJoiner,
    connectToCoordinator,
    handleMemberGone,
    teardown,
  };

  const eventHandlers: WalkieEventHandlers = {
    signal: (from, type, body) => handleWalkieSignal(signalContext, from, type, body),
    guestPending: (guest) => dispatch({ type: 'guestPending', guest }),
    guestAdmitted: (connId, remoteAddress, deviceName) => void acceptGuestJoin(connId, remoteAddress, deviceName, true),
    guestLeft: (connId) => {
      handleMemberGone(GUEST_PREFIX + connId, true);
      dispatch({ type: 'guestGone', connId });
    },
    pinComputed: (pin) => dispatch({ type: 'pin', pin }),
    hostEnded: (reason) => {
      // A kick closes with the same normal code as a session end, so only the reason tells them apart.
      if (reason === 'removed by host') setError(t('tools.removedByHost'));
      teardown();
    },
    hostClosed: (reason) => {
      // A block is reported as a plain rejection.
      if (reason === 'rejected by host' || reason === 'blocked') setError(t('tools.rejectedByHost'));
      else if (reason === 'removed by host') setError(t('tools.removedByHost'));
      else setError(reason || t('walkie.connectionLost'));
      teardown();
    },
    hostError: (message) => {
      setError(message);
      // Some WebSocket stacks report an abrupt TLS teardown (such as a kick) as an error rather than a
      // close, so an error also ends the session.
      teardown();
    },
    deviceDisconnected: (deviceId) => {
      dispatch({ type: 'undiscovered', deviceId });
      if (!live.sessionId) return;
      if (live.isCoordinator) handleMemberGone(deviceId, true);
      // Losing the coordinator ends the session. Guest joins are handled by the host-closed and
      // host-ended listeners instead.
      else if (deviceId === live.coordinatorId) teardown();
    },
  };
  const handlersRef = useRef(eventHandlers);
  useEffect(() => {
    handlersRef.current = eventHandlers;
  });
  useWalkieEvents(handlersRef);

  return {
    state,
    volume,
    setVolume,
    joinIpInput,
    setJoinIpInput,
    startSession: () => void startSession(),
    joinSession: (coordinatorId: string, sessionId: string) => void joinSession(coordinatorId, sessionId),
    joinByAddress,
    acceptGuestJoin: (connId: string, remoteAddress: string, deviceName?: string) => void acceptGuestJoin(connId, remoteAddress, deviceName),
    rejectGuestJoin,
    blockGuestJoin,
    kickMember: (m: Member) => removeMember(m, false),
    blockMember: (m: Member) => removeMember(m, true),
    leaveSession,
    toggleMute,
  };
}

export type WalkieSession = ReturnType<typeof useWalkieSession>;

import { useEffect, useRef, useState } from 'react';
import { t } from '../../i18n';
import { errorMessage } from '../../utils/errors';
import { toast } from '../../utils/toast';
import { type PairedSession, removePairedSession } from '../../types/peer';
import '../../i18n/en/tools';

export type ListenerPhase = 'idle' | 'connecting' | 'waiting-pin' | 'listening';

interface ListenerCalls {
  joinGuest: (host: string) => Promise<unknown>;
  joinPaired: (session: PairedSession) => Promise<unknown>;
  leave: () => Promise<unknown>;
  /** Asks running sessions to announce themselves again, so the list is ready for the next join. */
  querySessions: () => unknown;
}

/**
 * The listening side of an audio tool (Audio Sink, Remote Mic): joining a host by a typed address, a scanned QR code
 * or a paired device's session token, waiting for the PIN, and leaving. The tool's events move it along through the
 * setters it returns.
 */
export function useListenerJoin(calls: ListenerCalls) {
  const [joinIpInput, setJoinIpInput] = useState('');
  const [phase, setPhase] = useState<ListenerPhase>('idle');
  const [pin, setPin] = useState<string | null>(null);
  // Shown inline on the connect page: failed joins, rejections and removals.
  const [error, setError] = useState<string | null>(null);
  const [hostLabel, setHostLabel] = useState<string | null>(null);
  // Sessions hosted by paired devices that this device has not joined.
  const [pairedSessions, setPairedSessions] = useState<Map<string, PairedSession>>(new Map());
  const [scanning, setScanning] = useState(false);

  // The scanner captures its callback when it opens and calls it later, and a session token can arrive in
  // between, so the latest map is read through a ref.
  const pairedSessionsRef = useRef(pairedSessions);
  useEffect(() => { pairedSessionsRef.current = pairedSessions; }, [pairedSessions]);

  const start = (label: string) => {
    setError(null);
    setPhase('connecting');
    setPin(null);
    setHostLabel(label);
  };

  // A join that could not even be sent ends the connecting card with the reason.
  const failJoin = (err: unknown) => {
    setPhase('idle');
    setPin(null);
    setError(t('tools.joinFailed', { reason: errorMessage(err) }));
  };

  const joinPaired = async (session: PairedSession) => {
    // A paired join skips the PIN; the admitted event fires once the host verifies the token.
    start(session.deviceName);
    removePairedSession(setPairedSessions, session.deviceId);
    try {
      await calls.joinPaired(session);
    } catch (err) {
      failJoin(err);
      // Still hosted, so it stays joinable.
      setPairedSessions((prev) => new Map(prev).set(session.deviceId, session));
    }
  };

  // Pairing is already the trust decision, so an address that belongs to a paired host with a session token uses
  // the token; an unknown host gets the PIN. A QR code can carry several addresses for the same machine (comma
  // separated), and only some may be routable.
  const joinByAddress = (rawHost: string) => {
    const candidates = rawHost.split(',').map((s) => s.trim()).filter(Boolean);
    if (candidates.length === 0) return;
    const paired = Array.from(pairedSessionsRef.current.values()).find((s) => candidates.includes(s.host));
    if (paired) {
      setJoinIpInput(paired.host);
      void joinPaired(paired);
      return;
    }
    setJoinIpInput(candidates[0]);
    start(rawHost.trim());
    calls.joinGuest(rawHost.trim()).catch(failJoin);
  };

  const scanned = (text: string) => {
    setScanning(false);
    joinByAddress(text);
  };

  const leave = async () => {
    try {
      await calls.leave();
    } catch (err) {
      toast.error(t('tools.stopFailed', { reason: errorMessage(err) }));
    }
    setPhase('idle');
    setHostLabel(null);
    setPin(null);
    // Re-query sessions so the user can join again straight away.
    Promise.resolve(calls.querySessions()).catch(() => {});
  };

  return {
    joinIpInput, setJoinIpInput, pin, setPin, pairedSessions, setPairedSessions, joinPaired, joinByAddress,
    listenerPhase: phase, setListenerPhase: setPhase,
    listenerError: error, setListenerError: setError,
    activeHostLabel: hostLabel, setActiveHostLabel: setHostLabel,
    showScannerModal: scanning, setShowScannerModal: setScanning,
    handleDecodedHost: scanned, leaveListening: leave,
  };
}

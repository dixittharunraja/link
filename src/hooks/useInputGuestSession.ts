import { useClaimGuestRequests } from './useGuestRequests';
import { useEffect, useRef, useState } from 'react';
import type { InputGuestMode } from '../types/link';
import { errorMessage } from '../utils/errors';
import { reportFailure } from '../utils/reportFailure';
import { t } from '../i18n';
import { startVisibleInterval } from './useVisibleInterval';
import { link as linkApi } from '../bridge/link';
import '../i18n/en/tools';


/** A device using this one's input server, unpaired (by address) or paired. */
export type InputGuest = { ip?: string; deviceId?: string; name: string; mode: string };
type PendingGuest = { connId: string; ip: string; name: string; pin: string };

interface Options {
  mode: InputGuestMode;
  /** The name this device joins under when it has none of its own. */
  joinName: string;
  localDeviceName?: string;
  /** Start this device's own guest host while the tool is open (a computer's runs all the time). */
  startHost: boolean;
  /** Shown when the host turns this device away as the wrong kind of target. */
  unsupportedTarget?: string;
  /** Called once the host admits this device; `target` is the resolved host, else the one typed. */
  onAdmitted?: (target: string | null, hostDeviceType?: string) => void;
}

// The four input-guest tools (Presenter, Remote Input, Remote Control, Extend Screen) share one host/guest
// protocol on the input guest port: a host admits guests of its mode by PIN, a guest joins by address.
export function useInputGuestSession({ mode, joinName, localDeviceName, startHost, unsupportedTarget, onAdmitted }: Options) {
  // While this mode's screen is open, its join requests show here rather than app-wide.
  useClaimGuestRequests(`input:${mode}`);
  const [admittedGuests, setAdmittedGuests] = useState<InputGuest[]>([]);
  const [pairedSessions, setPairedSessions] = useState<InputGuest[]>([]);
  const [pendingGuests, setPendingGuests] = useState<PendingGuest[]>([]);
  const [hostError, setHostError] = useState<string | null>(null);

  const [joinIpInput, setJoinIpInput] = useState('');
  const [showScannerModal, setShowScannerModal] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [connectingPhase, setConnectingPhase] = useState<'connecting' | 'waiting-pin'>('connecting');
  const [pin, setPin] = useState<string | null>(null);
  const [activeHost, setActiveHost] = useState<string | null>(null);
  const [connectError, setConnectError] = useState<string | null>(null);

  // Read from the long-lived event listeners, which must see the latest values.
  const activeHostRef = useRef<string | null>(null);
  const onAdmittedRef = useRef(onAdmitted);
  useEffect(() => { onAdmittedRef.current = onAdmitted; }, [onAdmitted]);

  const refresh = async () => {
    try {
      const res = await linkApi.getInputGuestStatus();
      const guests: InputGuest[] = res?.admittedGuests || [];
      setAdmittedGuests(guests);
      setPairedSessions(res?.pairedSessions || []);
      setPendingGuests((prev) => prev.filter((pg) => !guests.some((g) => g.ip === pg.ip)));
    } catch {}
  };

  const resetConnecting = () => {
    setConnecting(false);
    setPin(null);
    setConnectingPhase('connecting');
  };

  const setHost = (host: string | null) => {
    activeHostRef.current = host;
    setActiveHost(host);
  };

  useEffect(() => {
    if (startHost) {
      setHostError(null);
      Promise.resolve(linkApi.startInputGuestHost()).catch((err: unknown) => {
        setHostError(errorMessage(err, t('tools.hostFailed')));
      });
    }
    void refresh();

    const unsubRoster = linkApi.onInputGuestRosterChanged(() => refresh());
    const unsubPin = linkApi.onInputGuestPinPending((connId, pinCode, remoteAddress, name, guestMode) => {
      if (guestMode === mode) {
        setPendingGuests((prev) => [...prev.filter((g) => g.connId !== connId), { connId, ip: remoteAddress, name, pin: pinCode }]);
      }
    });
    const unsubPinReq = linkApi.onInputGuestPinRequired((computedPin) => {
      setPin(computedPin);
      setConnectingPhase('waiting-pin');
    });
    const unsubAdmitted = linkApi.onInputGuestAdmitted((admittedMode, resolvedHost, hostDeviceType) => {
      if (admittedMode === mode) {
        resetConnecting();
        onAdmittedRef.current?.(resolvedHost || activeHostRef.current, hostDeviceType);
      }
    });
    const unsubClosed = linkApi.onInputGuestClosed((reason) => {
      resetConnecting();
      if (reason && reason !== 'disconnected') {
        setConnectError(
          reason === 'rejected by host' || reason === 'blocked'
            ? t('tools.rejectedByHost')
            : reason === 'unsupported target' && unsupportedTarget
              ? unsupportedTarget
              : reason,
        );
      }
    });
    const unsubError = linkApi.onInputGuestError((err) => {
      resetConnecting();
      setConnectError(err || t('tools.connectFailed'));
    });
    const stopPolling = startVisibleInterval(refresh, 2000);

    return () => {
      stopPolling();
      unsubRoster?.();
      unsubPin?.();
      unsubPinReq?.();
      unsubAdmitted?.();
      unsubClosed?.();
      unsubError?.();
    };
  }, [mode, startHost, unsupportedTarget]);

  const connect = (targetHost?: string) => {
    const target = (targetHost || joinIpInput).trim();
    if (!target) return;
    setConnectError(null);
    setConnecting(true);
    setPin(null);
    setConnectingPhase('connecting');
    setHost(target);
    Promise.resolve(linkApi.joinInputGuest(target, localDeviceName || joinName, mode)).catch((err: unknown) => {
      // Without this the connecting card would wait for an answer that cannot come. A later attempt keeps its own.
      if (activeHostRef.current !== target) return;
      resetConnecting();
      setHost(null);
      setConnectError(t('tools.joinFailed', { reason: errorMessage(err) }));
    });
  };

  const cancelConnect = () => {
    // Best effort: a join that is still open is dropped by the host when no PIN arrives.
    linkApi.leaveInputGuest().catch(() => {});
    resetConnecting();
    setHost(null);
  };

  // The request leaves the list at once; a host that could not pass the answer on says so afterwards.
  const answerPending = (connId: string, answer: Promise<unknown> | undefined) => {
    reportFailure(answer, 'tools.guestAnswerFailed');
    setPendingGuests((prev) => prev.filter((pg) => pg.connId !== connId));
  };
  const acceptPending = (connId: string) => answerPending(connId, linkApi.acceptInputGuest(connId));
  const rejectPending = (connId: string) => answerPending(connId, linkApi.rejectInputGuest(connId));
  const blockPending = (connId: string) => answerPending(connId, linkApi.blockInputGuest(connId));

  /**
   * Ends (or blocks) a guest. One joined by address is dropped by the server; a paired one only gets
   * muted, so `stopPaired` also tells it to stop.
   */
  const endGuest = async (
    guest: InputGuest,
    block: boolean,
    { stopPaired, kickPairedOnBlock = false, blockName = t('tools.guest.defaultName') }: {
      stopPaired?: (deviceId: string) => Promise<void>;
      kickPairedOnBlock?: boolean;
      blockName?: string;
    } = {},
  ) => {
    if (guest.ip) {
      if (block) await linkApi.blockDevice(guest.ip, guest.name || blockName, 'ip');
      await linkApi.kickInputGuest(guest.ip);
    } else if (guest.deviceId) {
      if (block) await linkApi.blockDevice(guest.deviceId, guest.name || t('tools.guest.defaultDevice'), 'device');
      if (!block || kickPairedOnBlock) await linkApi.kickInputGuest(guest.deviceId);
      await stopPaired?.(guest.deviceId);
    }
    await refresh();
  };

  /** The one guest (unpaired first, then paired) using this tool's mode. */
  const activeGuest = admittedGuests.find((g) => g.mode === mode) || pairedSessions.find((p) => p.mode === mode) || null;

  return {
    admittedGuests, activeGuest, pendingGuests, hostError,
    joinIpInput, setJoinIpInput, showScannerModal, setShowScannerModal,
    connecting, connectingPhase, pin, activeHost, connectError,
    connect, cancelConnect, acceptPending, rejectPending, blockPending, endGuest,
  };
}

export type InputGuestSessionState = ReturnType<typeof useInputGuestSession>;

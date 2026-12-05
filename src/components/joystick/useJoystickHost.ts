import { useCallback, useEffect, useState } from 'react';
import { t, type MessageKey } from '../../i18n';
import type { JoystickController, JoystickDriverStatus } from '../../types/link';
import { errorMessage } from '../../utils/errors';
import { toast } from '../../utils/toast';
import { link } from '../../bridge/link';
import '../../i18n/en/joystick';

export interface PendingGuest {
  connId: string;
  ip: string;
  name: string;
  pin: string;
}

/** Shows a failed host action instead of leaving its rejection unhandled. */
function report(call: Promise<unknown> | undefined, key: MessageKey): void {
  Promise.resolve(call).catch((err: unknown) => toast.error(t(key, { reason: errorMessage(err) })));
}

/**
 * The computer side of the joystick tool: the virtual controller driver's state, the connected
 * controllers, and the controllers waiting to be let in. Does nothing on a phone (`enabled` false).
 */
export function useJoystickHost(enabled: boolean) {
  const linkApi = link;
  const [driverStatus, setDriverStatus] = useState<JoystickDriverStatus>('unknown');
  const [driverError, setDriverError] = useState<string | null>(null);
  const [checkingDriver, setCheckingDriver] = useState(false);
  const [controllers, setControllers] = useState<JoystickController[]>([]);
  const [pendingGuests, setPendingGuests] = useState<PendingGuest[]>([]);

  const refreshStatus = useCallback(async () => {
    try {
      const status = await linkApi.getJoystickStatus();
      setDriverStatus(status?.driverStatus || 'unknown');
      setDriverError(status?.driverError || null);
      const connected = status?.connectedControllers || [];
      setControllers(connected);
      setPendingGuests((prev) => prev.filter((pg) => !connected.some((c) => c.ip === pg.ip)));
    } catch {
      // The roster event fires again on the next change; until then the last list stays shown.
    }
  }, [linkApi]);

  const verifyDriver = useCallback(async () => {
    setCheckingDriver(true);
    try {
      const status = await linkApi.checkJoystickDriver();
      setDriverStatus(status?.driverStatus || 'unknown');
      setDriverError(status?.driverError || null);
    } catch {
      // A failed check leaves the previous driver status shown.
    } finally {
      setCheckingDriver(false);
    }
  }, [linkApi]);

  useEffect(() => {
    if (!enabled) return;
    void verifyDriver();
    void refreshStatus();
    const unsubStatus = linkApi.onJoystickDriverStatus((status, error) => {
      setDriverStatus(status);
      setDriverError(error);
    });
    const unsubRoster = linkApi.onJoystickRosterChanged(() => { void refreshStatus(); });
    const unsubGuest = linkApi.onJoystickGuestPinPending((connId: string, pin: string, ip: string, name: string) => {
      setPendingGuests((prev) => [...prev.filter((g) => g.connId !== connId), { connId, ip, name, pin }]);
    });
    return () => {
      unsubStatus?.();
      unsubRoster?.();
      unsubGuest?.();
    };
  }, [linkApi, enabled, verifyDriver, refreshStatus]);

  /** Answers a pending controller; the request leaves the list whatever the answer. */
  const answerGuest = (connId: string, answer: 'accept' | 'reject' | 'block') => {
    const call = answer === 'accept' ? linkApi.acceptJoystickGuest(connId)
      : answer === 'reject' ? linkApi.rejectJoystickGuest(connId)
      : linkApi.blockJoystickGuest(connId);
    report(call, 'joystick.err.guest');
    setPendingGuests((prev) => prev.filter((pg) => pg.connId !== connId));
  };

  return {
    driverStatus,
    driverError,
    checkingDriver,
    controllers,
    pendingGuests,
    verifyDriver,
    kick: (c: JoystickController) => report(linkApi.kickJoystickController(c.ip), 'joystick.err.kick'),
    block: (c: JoystickController) => report(linkApi.blockJoystickController(c.ip, c.name), 'joystick.err.block'),
    answerGuest,
  };
}

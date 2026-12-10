import { useState } from 'react';
import { useVisibleInterval } from '../../hooks/useVisibleInterval';
import type { PolledToolId } from './toolList';
import { link } from '../../bridge/link';

export type ActiveTools = Record<PolledToolId, boolean>;

const NONE_ACTIVE: ActiveTools = {
  'audio-sink': false,
  'remote-mic': false,
  'file-transfer': false,
  joystick: false,
  presenter: false,
  'remote-input': false,
  'remote-control': false,
  'extend-screen': false,
};

/**
 * Which tools have a live session, for the "Active" badge on their tiles. Asked every 2 s while the window is
 * shown (useVisibleInterval pauses it when hidden). A status call that fails leaves that tool as it was.
 */
export function useActiveTools(): ActiveTools {
  const [active, setActive] = useState<ActiveTools>(NONE_ACTIVE);

  const check = () => {
    const api = link;
    const merge = (patch: Partial<ActiveTools>) => setActive((prev) => ({ ...prev, ...patch }));
    const ignore = () => {};

    Promise.resolve(api.getAudioSinkStatus())
      .then((s) => merge({ 'audio-sink': !!(s?.hosting || s?.listening) }))
      .catch(ignore);
    Promise.resolve(api.getRemoteMicStatus())
      .then((s) => merge({ 'remote-mic': !!(s?.hosting || s?.streaming) }))
      .catch(ignore);
    Promise.resolve(api.getPortalStatus())
      .then((s) => merge({ 'file-transfer': !!(s?.connected || s?.transferring || s?.webMode) }))
      .catch(ignore);
    // Only a PC hosts controllers; a phone is one.
    if (api.supports('joystickHost')) {
      Promise.resolve(api.getJoystickStatus())
        .then((s) => merge({ joystick: !!(s?.connectedControllers && s.connectedControllers.length > 0) }))
        .catch(ignore);
    }
    // The input guest server hosts presenter, touchpad, remote control and extend screen. Unpaired guests and
    // paired devices driving this PC both count as a live session.
    Promise.resolve(api.getInputGuestStatus())
      .then((s) => {
        const sessions: { mode: string }[] = [...(s?.admittedGuests || []), ...(s?.pairedSessions || [])];
        const has = (mode: string) => sessions.some((g) => g.mode === mode);
        merge({
          presenter: has('presenter'),
          'remote-input': has('touchpad'),
          'remote-control': has('remotecontrol'),
          'extend-screen': has('extendscreen'),
        });
      })
      .catch(ignore);
  };

  useVisibleInterval(check, 2000);
  return active;
}

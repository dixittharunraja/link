import { useEffect, useMemo, useRef } from 'react';
import { pushBackHandler } from '../../utils/backNav';
import { link } from '../../bridge/link';
import { DEFAULT_TURBO, TURBO_RATES, type TurboSettings } from '../../types/joystick';

/** The full controller state sent to the host. */
interface PadState {
  lx: number; ly: number; rx: number; ry: number; lt: number; rt: number; buttons: number;
}

type Axis = Exclude<keyof PadState, 'buttons'>;

/** What the touch controls write to. Plain mutations of a ref: the send loop picks them up. */
export interface PadInput {
  button: (bit: number, down: boolean) => void;
  set: (patch: Partial<Pick<PadState, Axis>>) => void;
}

const idle = (): PadState => ({ lx: 0, ly: 0, rx: 0, ry: 0, lt: 0, rt: 0, buttons: 0 });

// The host pings every second (PING_INTERVAL in core/joystick.rs). Pings can stall for several
// seconds on a busy network or a power-saving Wi-Fi radio, so a generous timeout avoids tearing
// down a working session while still closing within ~12s when the host is gone.
const PING_TIMEOUT_MS = 12000;
const PING_CHECK_INTERVAL_MS = 1000;
// How often an unchanged controller state is sent again, so a lost packet is repaired quickly.
const JOYSTICK_HEARTBEAT_MS = 100;
// Checked every frame so a change goes out at once; an unchanged state only as a heartbeat.
const SEND_CHECK_MS = 16;

// Fire-and-forget native calls: a lost state packet is repaired by the next heartbeat, and a failed
// vibration or immersive toggle is cosmetic, so a rejection is dropped rather than left unhandled.
const ignore = () => {};

interface SessionOptions {
  host: string;
  haptics: boolean;
  /** Buttons the host repeats on its own while held (core/plugins/gamepad.rs). */
  turbo?: TurboSettings;
  /** True while a custom layout is being edited: the pad is released and nothing is held. */
  editing: boolean;
  onClose: () => void;
  onDisconnected: (reason: string) => void;
}

/**
 * The live connection behind the gamepad surface: immersive mode, the hardware back button, the
 * send loop (a change goes out at once, an unchanged state every 100 ms so a dropped UDP packet
 * cannot leave a button stuck), and the disconnect watchdog. Returns the PadInput the controls use.
 */
export function useJoystickSession({ host, haptics, turbo = DEFAULT_TURBO, editing, onClose, onDisconnected }: SessionOptions): PadInput {
  const linkApi = link;
  const state = useRef<PadState>(idle());
  const hapticsRef = useRef(haptics);
  hapticsRef.current = haptics;
  const turboRef = useRef(turbo);
  turboRef.current = turbo;

  useEffect(() => {
    linkApi.setImmersiveMode(true).catch(ignore);
    return () => {
      linkApi.setImmersiveMode(false).catch(ignore);
    };
  }, [linkApi]);

  useEffect(() => pushBackHandler(() => {
    onClose();
    return true;
  }), [onClose]);

  useEffect(() => {
    let lastSent = '';
    let lastSentAt = 0;
    const interval = setInterval(() => {
      const s = state.current;
      const now = Date.now();
      // The host does the repeating, so a held turbo button is sent once like any other.
      const { buttons: turboBits, speed } = turboRef.current;
      const rate = turboBits ? TURBO_RATES[speed] : 0;
      const current = `${s.lx} ${s.ly} ${s.rx} ${s.ry} ${s.lt} ${s.rt} ${s.buttons} ${turboBits} ${rate}`;
      if (current === lastSent && now - lastSentAt < JOYSTICK_HEARTBEAT_MS) return;
      lastSent = current;
      lastSentAt = now;
      linkApi.sendJoystickState(host, s.lx, s.ly, s.rx, s.ry, s.lt, s.rt, s.buttons, turboBits, rate).catch(ignore);
    }, SEND_CHECK_MS);
    return () => clearInterval(interval);
  }, [host, linkApi]);

  // Entering edit mode releases everything: a control held at that moment never receives its
  // touchend once pointer events are disabled, and would stay pressed.
  useEffect(() => {
    if (editing) state.current = idle();
  }, [editing]);

  // Held in a ref so the watchdog depends only on linkApi; re-subscribing on every parent render
  // would churn the native listener and could miss heartbeats, tripping it on a healthy connection.
  const onDisconnectedRef = useRef(onDisconnected);
  useEffect(() => { onDisconnectedRef.current = onDisconnected; }, [onDisconnected]);

  // Disconnects are detected two ways: a forced disconnect with a reason from the host, and a
  // heartbeat watchdog for silent drops. `fired` stops onDisconnected firing twice.
  useEffect(() => {
    let fired = false;
    let lastPingAt = Date.now();
    const fireOnce = (reason: string) => {
      if (fired) return;
      fired = true;
      onDisconnectedRef.current(reason);
    };
    const unsubPing = linkApi.onJoystickPing(() => { lastPingAt = Date.now(); });
    const unsubForced = linkApi.onJoystickForcedDisconnect((reason: string) => fireOnce(reason));
    const watchdog = setInterval(() => {
      if (Date.now() - lastPingAt > PING_TIMEOUT_MS) fireOnce('connection_lost');
    }, PING_CHECK_INTERVAL_MS);
    return () => {
      clearInterval(watchdog);
      unsubPing?.();
      unsubForced?.();
    };
  }, [linkApi]);

  return useMemo<PadInput>(() => ({
    button: (bit, down) => {
      const s = state.current;
      s.buttons = down ? (s.buttons | bit) : (s.buttons & ~bit);
      if (hapticsRef.current) linkApi.vibrate(60, 15).catch(ignore);
    },
    set: (patch) => {
      Object.assign(state.current, patch);
    },
  }), [linkApi]);
}

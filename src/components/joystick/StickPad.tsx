import React, { useCallback, useRef, useState } from 'react';
import { useGlobalTouchTracking } from '../../hooks/useGlobalTouchTracking';
import {
  DEFAULT_SENSITIVITY, STICK_CLICK_HOLD_MS, STICK_CLICK_MAX_TRAVEL, STICK_CLICK_TAP_MS, stickResponse,
} from '../../types/joystick';
import { STICK_RANGE, cssVars, px, rawDeltaToVisual } from './geometry';

interface StickPadProps {
  label: string;
  diameter?: number;
  sensitivity?: number;
  onChange: (x: number, y: number) => void;
  onClick?: (down: boolean) => void;
}

// How long a quick-tap click (L3/R3) stays down: enough for games that toggle sprint or crouch.
const CLICK_PULSE_MS = 80;

/**
 * Analog stick. Each touch control tracks its own touch identifier, so two sticks can be used at
 * once. A quick tap that barely moves clicks the stick (L3/R3), and a press held still keeps it
 * down until release.
 */
export const StickPad: React.FC<StickPadProps> = ({ label, diameter = 136, sensitivity = DEFAULT_SENSITIVITY, onChange, onClick }) => {
  const baseRef = useRef<HTMLDivElement>(null);
  const [nub, setNub] = useState({ x: 0, y: 0 });
  const [clicked, setClicked] = useState(false);
  const touchId = useRef<number | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onClickRef = useRef(onClick);
  onClickRef.current = onClick;
  const press = useRef<{ startedAt: number; maxTravel: number; held: boolean; holdTimer?: ReturnType<typeof setTimeout> }>(
    { startedAt: 0, maxTravel: 0, held: false },
  );

  // A larger travel radius makes finger jitter a smaller fraction of the range, so the stick feels
  // precise; the default is bounded by the rotated phone's short side (see the layout comment in
  // BuiltinLayout). `diameter` is overridden for Driving's stacked sticks and Custom scaling.
  const radius = diameter / 2 - 8;
  const nubSize = Math.round(diameter * 0.38);

  const setClick = useCallback((down: boolean) => {
    setClicked(down);
    onClickRef.current?.(down);
  }, []);

  const update = useCallback((clientX: number, clientY: number) => {
    const rect = baseRef.current?.getBoundingClientRect();
    if (!rect) return;
    const rawDx = clientX - (rect.left + rect.width / 2);
    const rawDy = clientY - (rect.top + rect.height / 2);
    const rawDist = Math.hypot(rawDx, rawDy);
    const clampedDist = Math.min(rawDist, radius);
    const ux = rawDist > 0 ? rawDx / rawDist : 0;
    const uy = rawDist > 0 ? rawDy / rawDist : 0;

    // The nub follows the raw position; the deadzone only affects the sent value.
    setNub(rawDeltaToVisual(ux * clampedDist, uy * clampedDist));

    const p = press.current;
    p.maxTravel = Math.max(p.maxTravel, clampedDist / radius);
    // Moving off the spot cancels a pending hold-to-click.
    if (p.maxTravel > STICK_CLICK_MAX_TRAVEL && !p.held) clearTimeout(p.holdTimer);

    // A press that may still become a click does not move the stick, so a tap in the middle of the
    // pad does not nudge the character.
    const clickPossible = p.maxTravel <= STICK_CLICK_MAX_TRAVEL && !p.held && !!onClickRef.current;
    const outDist = clickPossible ? 0 : stickResponse(clampedDist / radius, sensitivity) * radius;
    // Y is inverted because XInput treats up as positive while screen Y grows downward.
    const out = rawDeltaToVisual(ux * outDist, uy * outDist);
    onChangeRef.current(Math.round((out.x / radius) * STICK_RANGE), Math.round((-out.y / radius) * STICK_RANGE));
  }, [sensitivity, radius]);

  const reset = useCallback(() => {
    const p = press.current;
    clearTimeout(p.holdTimer);
    const quickTap = !p.held && p.maxTravel <= STICK_CLICK_MAX_TRAVEL && Date.now() - p.startedAt < STICK_CLICK_TAP_MS;
    if (p.held) {
      p.held = false;
      setClick(false);
    } else if (quickTap && onClickRef.current) {
      setClick(true);
      setTimeout(() => setClick(false), CLICK_PULSE_MS);
    }
    touchId.current = null;
    setNub({ x: 0, y: 0 });
    onChangeRef.current(0, 0);
  }, [setClick]);

  // Window-level tracking keeps following the thumb outside the pad and guarantees a release.
  useGlobalTouchTracking(touchId, update, reset);

  const onTouchStart = (e: React.TouchEvent) => {
    e.preventDefault();
    if (touchId.current !== null) return;
    const touch = e.changedTouches[0];
    touchId.current = touch.identifier;
    const p = press.current;
    p.startedAt = Date.now();
    p.maxTravel = 0;
    p.held = false;
    clearTimeout(p.holdTimer);
    if (onClickRef.current) {
      p.holdTimer = setTimeout(() => {
        if (touchId.current === null || press.current.maxTravel > STICK_CLICK_MAX_TRAVEL) return;
        press.current.held = true;
        setClick(true);
      }, STICK_CLICK_HOLD_MS);
    }
    update(touch.clientX, touch.clientY);
  };

  return (
    <div
      ref={baseRef}
      className={clicked ? 'jo-stick jo-stick--clicked' : 'jo-stick'}
      style={cssVars({ '--jo-d': px(diameter), '--jo-nub': px(nubSize) })}
      onTouchStart={onTouchStart}
    >
      <div className="jo-stick-nub jo-inert" style={cssVars({ '--jo-nx': px(nub.x), '--jo-ny': px(nub.y) })} />
      <span className="jo-stick-label jo-inert">{label}</span>
    </div>
  );
};

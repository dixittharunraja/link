import React, { useCallback, useRef, useState } from 'react';
import { t } from '../../i18n';
import { useGlobalTouchTracking } from '../../hooks/useGlobalTouchTracking';
import { DEFAULT_SENSITIVITY, triggerDragFactorForSensitivity, wheelDegreesForSensitivity } from '../../types/joystick';
import { STICK_RANGE, TRIGGER_RANGE, cssVars, px, rawDeltaToVisual } from './geometry';
import '../../i18n/en/joystick';

interface TriggerDragPadProps {
  label: string;
  width?: number;
  height?: number;
  /** false = pull (drag down for more), true = push (drag up for more). */
  invert?: boolean;
  sensitivity?: number;
  onChange: (v: number) => void;
}

/**
 * Analog pedal for the LT/RT 'pull' and 'push' modes. In 'pull' dragging visually down increases
 * the value, like pressing a pedal; 'push' reverses the direction. Releasing returns to 0.
 */
export const TriggerDragPad: React.FC<TriggerDragPadProps> = ({ label, width = 66, height = 130, invert = false, sensitivity = DEFAULT_SENSITIVITY, onChange }) => {
  const [value, setValue] = useState(0);
  const touchId = useRef<number | null>(null);
  const start = useRef({ x: 0, y: 0 });
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  // Full travel scales with the pad's length (a taller pedal gives finer control) and shrinks with
  // higher sensitivity.
  const dragPx = Math.max(24, height * 0.55 * triggerDragFactorForSensitivity(sensitivity));

  const reset = useCallback(() => {
    touchId.current = null;
    setValue(0);
    onChangeRef.current(0);
  }, []);

  const update = useCallback((clientX: number, clientY: number) => {
    const vis = rawDeltaToVisual(clientX - start.current.x, clientY - start.current.y);
    const travel = Math.max(0, Math.min(1, (invert ? -vis.y : vis.y) / dragPx));
    const v = Math.round(travel * TRIGGER_RANGE);
    setValue(v);
    onChangeRef.current(v);
  }, [dragPx, invert]);

  useGlobalTouchTracking(touchId, update, reset);

  return (
    <div
      className="jo-pedal"
      style={cssVars({ '--jo-w': px(width), '--jo-h': px(height), '--jo-fill': `${(value / TRIGGER_RANGE) * 100}%` })}
      onTouchStart={(e) => {
        e.preventDefault();
        if (touchId.current !== null) return;
        const touch = e.changedTouches[0];
        touchId.current = touch.identifier;
        start.current = { x: touch.clientX, y: touch.clientY };
      }}
    >
      <div className="jo-pedal-label jo-inert">{label}</div>
      <div className="jo-pedal-fill jo-inert" />
    </div>
  );
};

interface SteeringWheelProps {
  diameter?: number;
  sensitivity?: number;
  onChange: (x: number) => void;
}

/** Steering wheel: drag around the rim to turn it; releasing springs back to center. */
export const SteeringWheel: React.FC<SteeringWheelProps> = ({ diameter = 160, sensitivity = DEFAULT_SENSITIVITY, onChange }) => {
  const wheelRef = useRef<HTMLDivElement>(null);
  const touchId = useRef<number | null>(null);
  const lastAngle = useRef(0);
  const rotationRef = useRef(0);
  const [rotation, setRotation] = useState(0);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const maxDegrees = wheelDegreesForSensitivity(sensitivity);

  const angleAt = useCallback((clientX: number, clientY: number) => {
    const rect = wheelRef.current?.getBoundingClientRect();
    if (!rect) return 0;
    const vis = rawDeltaToVisual(clientX - (rect.left + rect.width / 2), clientY - (rect.top + rect.height / 2));
    return Math.atan2(vis.y, vis.x) * (180 / Math.PI);
  }, []);

  const applyRotation = useCallback((deg: number) => {
    const clamped = Math.max(-maxDegrees, Math.min(maxDegrees, deg));
    rotationRef.current = clamped;
    setRotation(clamped);
    onChangeRef.current(Math.round((clamped / maxDegrees) * STICK_RANGE));
  }, [maxDegrees]);

  const reset = useCallback(() => {
    touchId.current = null;
    applyRotation(0);
  }, [applyRotation]);

  const update = useCallback((clientX: number, clientY: number) => {
    const a = angleAt(clientX, clientY);
    let delta = a - lastAngle.current;
    if (delta > 180) delta -= 360;
    if (delta < -180) delta += 360;
    lastAngle.current = a;
    applyRotation(rotationRef.current + delta);
  }, [angleAt, applyRotation]);

  useGlobalTouchTracking(touchId, update, reset);

  return (
    <div className="jo-wheel-wrap">
      <div
        ref={wheelRef}
        className={touchId.current === null ? 'jo-wheel jo-wheel--free' : 'jo-wheel'}
        style={cssVars({ '--jo-d': px(diameter), '--jo-rot': `${rotation}deg` })}
        onTouchStart={(e) => {
          e.preventDefault();
          if (touchId.current !== null) return;
          const touch = e.changedTouches[0];
          touchId.current = touch.identifier;
          lastAngle.current = angleAt(touch.clientX, touch.clientY);
        }}
      >
        <div className="jo-wheel-marker jo-inert" />
        <div className="jo-wheel-spoke jo-wheel-spoke--left jo-inert" />
        <div className="jo-wheel-spoke jo-wheel-spoke--right jo-inert" />
      </div>
      <span className="jo-wheel-label jo-inert">{t('joystick.cap.steer')}</span>
    </div>
  );
};

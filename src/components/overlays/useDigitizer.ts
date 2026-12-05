import { useEffect, useRef } from 'react';
import type React from 'react';
import { sendOrReport, sendQuietly } from './sendInput';
import { link } from '../../bridge/link';

// The digitizer's logical surface; the target scales it to its screen.
const DIGITIZER_RANGE = 10000;

type PenMapper = (cx: number, cy: number, width: number, height: number) => { lx: number; ly: number };

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/** A touch on an unrotated surface: the surface and the target screen share an orientation. */
const directMapper: PenMapper = (cx, cy, width, height) => ({
  lx: Math.round(clamp01(cx / width) * DIGITIZER_RANGE),
  ly: Math.round(clamp01(cy / height) * DIGITIZER_RANGE),
});

/**
 * A surface rotated sideways with CSS (useLandscapeOrientation): a touch position is turned back into the
 * target screen's axes. `secondary` is the 270-degree side.
 */
export function rotatedPenMapper(secondary: boolean): PenMapper {
  return (cx, cy, width, height) => {
    const rx = clamp01(cx / width);
    const ry = clamp01(cy / height);
    return {
      lx: Math.round(ry * DIGITIZER_RANGE),
      ly: Math.round((secondary ? rx : 1 - rx) * DIGITIZER_RANGE),
    };
  };
}

interface UseDigitizerOptions {
  deviceId: string;
  enabled: boolean;
  mapCoordinates?: PenMapper;
}

/** Absolute stylus positioning on the target: a session while enabled, and pointer handlers for the canvas. */
export function useDigitizer({ deviceId, enabled, mapCoordinates = directMapper }: UseDigitizerOptions) {
  const linkApi = link;
  const canvasRef = useRef<HTMLDivElement>(null);
  const penTouching = useRef(false);
  const penLastPos = useRef({ x: 0, y: 0 });

  useEffect(() => {
    if (!enabled) return;
    linkApi
      .sendDigitizerSession(deviceId, 'start', DIGITIZER_RANGE, DIGITIZER_RANGE)
      .catch((err: unknown) => console.error('Digitizer session start failed:', err));
    return () => {
      sendQuietly(linkApi.sendDigitizerSession(deviceId, 'end', DIGITIZER_RANGE, DIGITIZER_RANGE));
    };
  }, [deviceId, enabled, linkApi]);

  const sendPenAction = (action: 'undo' | 'redo') => {
    sendOrReport(linkApi.sendDigitizerAction(deviceId, action));
  };

  const dispatchEvent = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return;
    const { lx, ly } = mapCoordinates(e.clientX - rect.left, e.clientY - rect.top, rect.width, rect.height);
    penLastPos.current = { x: lx, y: ly };
    sendQuietly(
      linkApi.sendDigitizerEvent(deviceId, {
        x: lx, y: ly, touching: true, active: true,
        pressure: e.pressure || 1.0,
        tool: e.pointerType === 'pen' ? 'Pen' : 'Mouse',
      }),
    );
  };

  const handlePenPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    penTouching.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    dispatchEvent(e);
  };

  const handlePenPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (!penTouching.current || !linkApi) return;
    dispatchEvent(e);
  };

  const handlePenPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (!penTouching.current || !linkApi) return;
    penTouching.current = false;
    // The capture is already gone when the pointer was cancelled by the system.
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* nothing to release */ }
    sendQuietly(
      linkApi.sendDigitizerEvent(deviceId, {
        x: penLastPos.current.x, y: penLastPos.current.y, touching: false, active: true,
      }),
    );
  };

  return {
    canvasRef,
    sendPenAction,
    handlePenPointerDown,
    handlePenPointerMove,
    handlePenPointerUp,
  };
}

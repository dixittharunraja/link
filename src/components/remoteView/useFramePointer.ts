import { useCallback, useRef } from 'react';
import type React from 'react';
import type { RemoteControlInput } from '../../types/link';
import { boxPointToFrame, rotatedBoxPoint, type LandscapeSide } from './frameMapping';
import type { ViewportSize } from './useViewportSize';

/** Under about 2% of the frame (squared) a movement is still a tap. */
const TAP_DIST_SQ = 0.0004;
/** About 30 live-scroll steps a second is smooth without flooding the connection. */
const SCROLL_STEP_MS = 33;
/** How far one wheel notch scrolls, as a share of the frame. */
const WHEEL_STEP = 0.15;

interface Options {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  /** The page is rotated sideways on a phone held in portrait (see useLandscapeOrientation). */
  rotated: boolean;
  side: LandscapeSide;
  viewport: ViewportSize;
  /**
   * Viewing a PC, a drag scrolls while the finger moves, as on a touchscreen. A phone being viewed gets one
   * swipe gesture when the finger lifts, which is what its gesture injection expects.
   */
  liveScroll: boolean;
  sendInput: (input: RemoteControlInput) => void;
  /** A press while the session menu is open only closes it. */
  menuOpen: boolean;
  closeMenu: () => void;
}

interface Stamp {
  x: number;
  y: number;
  time: number;
}

/** Turns presses, drags and the wheel on the video into taps and scrolls on the host's screen. */
export function useFramePointer({ videoRef, rotated, side, viewport, liveScroll, sendInput, menuOpen, closeMenu }: Options) {
  // Where the press started, in frame coordinates.
  const startRef = useRef<Stamp | null>(null);
  // Where the last live-scroll step ended; null until the finger has moved far enough to be a scroll.
  const lastScrollRef = useRef<Stamp | null>(null);

  const mapToFrame = useCallback((clientX: number, clientY: number) => {
    const video = videoRef.current;
    if (!video) return null;
    if (rotated) return boxPointToFrame(rotatedBoxPoint(clientX, clientY, viewport, side), video.videoWidth, video.videoHeight);
    const rect = video.getBoundingClientRect();
    return boxPointToFrame(
      { x: clientX - rect.left, y: clientY - rect.top, boxW: rect.width, boxH: rect.height },
      video.videoWidth,
      video.videoHeight,
    );
  }, [videoRef, rotated, side, viewport]);

  const scroll = (from: { x: number; y: number }, to: { x: number; y: number }, duration: number) =>
    sendInput({ action: 'scroll', startX: from.x, startY: from.y, endX: to.x, endY: to.y, duration });

  const onPointerDown = (e: React.PointerEvent<HTMLElement>) => {
    if (menuOpen) {
      closeMenu();
      return;
    }
    const point = mapToFrame(e.clientX, e.clientY);
    if (!point) return;
    startRef.current = { ...point, time: Date.now() };
    lastScrollRef.current = null;
  };

  const onPointerMove = (e: React.PointerEvent<HTMLElement>) => {
    const start = startRef.current;
    if (!liveScroll || !start) return;
    const point = mapToFrame(e.clientX, e.clientY);
    if (!point) return;
    const last = lastScrollRef.current;
    if (!last && (point.x - start.x) ** 2 + (point.y - start.y) ** 2 < TAP_DIST_SQ) return;
    const now = Date.now();
    if (last && now - last.time < SCROLL_STEP_MS) return;
    const from = last ?? start;
    scroll(from, point, Math.max(16, now - from.time));
    lastScrollRef.current = { ...point, time: now };
  };

  const onPointerCancel = () => {
    startRef.current = null;
    lastScrollRef.current = null;
  };

  const onPointerUp = (e: React.PointerEvent<HTMLElement>) => {
    const start = startRef.current;
    if (!start) return;
    const point = mapToFrame(e.clientX, e.clientY);
    const duration = Math.max(50, Math.min(600, Date.now() - start.time));
    const last = lastScrollRef.current;
    onPointerCancel();
    // A live scroll already moved the page; send only what is left since its last step, and no tap.
    if (last) {
      if (point && point.y !== last.y) scroll(last, point, Math.max(16, Date.now() - last.time));
      return;
    }
    if (!point) return;
    if ((point.x - start.x) ** 2 + (point.y - start.y) ** 2 < TAP_DIST_SQ) {
      sendInput({ action: 'tap', x: point.x, y: point.y, button: e.button === 2 ? 'right' : 'left' });
    } else {
      scroll(start, point, duration);
    }
  };

  const onWheel = (e: React.WheelEvent<HTMLElement>) => {
    const point = mapToFrame(e.clientX, e.clientY);
    if (!point) return;
    const endY = Math.max(0, Math.min(1, point.y - (e.deltaY > 0 ? WHEEL_STEP : -WHEEL_STEP)));
    scroll(point, { x: point.x, y: endY }, 100);
  };

  return { onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onWheel };
}

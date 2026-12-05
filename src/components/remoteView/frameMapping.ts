import type { ViewportSize } from './useViewportSize';

export type LandscapeSide = 'landscape-primary' | 'landscape-secondary';

/** A pointer position inside the box the video is laid out in, and that box's size. */
export interface BoxPoint {
  x: number;
  y: number;
  boxW: number;
  boxH: number;
}

/**
 * clientX/clientY are physical screen coordinates, unaffected by the page's CSS rotation, so they are
 * converted into the rotated box's local pre-transform coordinates using the same rotation as
 * useLandscapeOrientation's transformDelta. The box is width:100vh/height:100vw, so its width is the
 * screen's height and its height the screen's width.
 */
export function rotatedBoxPoint(clientX: number, clientY: number, viewport: ViewportSize, side: LandscapeSide): BoxPoint {
  const boxW = viewport.h;
  const boxH = viewport.w;
  return side === 'landscape-secondary'
    ? { x: boxW - clientY, y: clientX, boxW, boxH }
    : { x: clientY, y: boxH - clientX, boxW, boxH };
}

/**
 * Maps a point in the box to a normalized (0..1) position within the video frame. The video keeps its
 * aspect ratio inside the box (object-fit: contain), so the same fit finds the frame's on-screen rect. A
 * point on the letterbox bars returns null rather than being clamped, which would misplace clicks.
 */
export function boxPointToFrame(point: BoxPoint, frameW: number, frameH: number): { x: number; y: number } | null {
  if (!frameW || !frameH) return null;
  const imgAspect = frameW / frameH;
  const wider = imgAspect > point.boxW / point.boxH;
  const renderW = wider ? point.boxW : point.boxH * imgAspect;
  const renderH = wider ? point.boxW / imgAspect : point.boxH;
  const offX = (point.boxW - renderW) / 2;
  const offY = (point.boxH - renderH) / 2;
  const fx = (point.x - offX) / renderW;
  const fy = (point.y - offY) / renderH;
  if (fx < 0 || fx > 1 || fy < 0 || fy > 1) return null;
  return { x: fx, y: fy };
}

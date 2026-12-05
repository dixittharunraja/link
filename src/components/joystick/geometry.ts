import type React from 'react';
import type { ControlId, CustomPreset, Placement } from '../../types/joystick';

// Wire ranges; must match the clamps in src-tauri/src/core/plugins/gamepad.rs.
export const STICK_RANGE = 1000;
// Triggers use XInput's 0-255 analog range. In 'tap' mode they send only 0 or the full value;
// pedal modes (TriggerDragPad) send the whole range.
export const TRIGGER_RANGE = 255;

// Button bits; must match the BUTTONS table in src-tauri/src/core/plugins/gamepad.rs.
export const BTN = {
  DPadUp: 1 << 0, DPadDown: 1 << 1, DPadLeft: 1 << 2, DPadRight: 1 << 3,
  Start: 1 << 4, Back: 1 << 5, LeftShoulder: 1 << 6, RightShoulder: 1 << 7,
  A: 1 << 8, B: 1 << 9, X: 1 << 10, Y: 1 << 11,
  LeftThumb: 1 << 12, RightThumb: 1 << 13,
};

export const SCALE_MIN = 0.6;
export const SCALE_MAX = 2.2;
/** Controls that resize on width and height independently (the rectangular shoulders/triggers). */
export const FREE_RESIZE_IDS: ReadonlySet<ControlId> = new Set<ControlId>(['lb', 'rb', 'lt', 'rt']);

export type Direction = 'up' | 'down' | 'left' | 'right';
type DeltaTransform = (dx: number, dy: number) => { dx: number; dy: number };

// Maps a raw touch delta into the rotated play area's visual frame. The overlay sits inside a
// .landscape-overlay or .landscape-overlay-reverse CSS rotation; JoystickOverlay updates this to
// match the current orientation. Module-level because every touch control reads it on each move.
let transformDelta: DeltaTransform = (dx, dy) => ({ dx: dy, dy: -dx });

export function setTransformDelta(next: DeltaTransform): void {
  transformDelta = next;
}

export function rawDeltaToVisual(dRawX: number, dRawY: number): { x: number; y: number } {
  const { dx, dy } = transformDelta(dRawX, dRawY);
  return { x: dx, y: dy };
}

/** The visual play area's size. Under the rotation the container is `height:100vw; width:100vh`,
 *  so its visual width is the window's inner height and vice versa. */
function visualViewport() {
  return { w: window.innerHeight, h: window.innerWidth };
}

/** Moves a placement by a visual pixel delta, clamped so a control cannot be dragged off-screen and lost. */
export function movePlacement(base: Placement, visX: number, visY: number): Placement {
  const { w, h } = visualViewport();
  return {
    ...base,
    x: Math.max(3, Math.min(97, base.x + (visX / w) * 100)),
    y: Math.max(5, Math.min(95, base.y + (visY / h) * 100)),
  };
}

export const clampScale = (v: number) => Math.max(SCALE_MIN, Math.min(SCALE_MAX, v));

/** Raw deltas that map to a pure visual direction, used to fan a combined D-pad or face block's
 *  pieces out from where the block sits when a preset switches to 'separate' mode. Going through
 *  rawDeltaToVisual keeps this consistent with DraggableControl's drag handling. */
const DIRECTION_RAW_DELTA: Record<Direction, { rawDx: number; rawDy: number }> = {
  up: { rawDx: 1, rawDy: 0 },
  down: { rawDx: -1, rawDy: 0 },
  left: { rawDx: 0, rawDy: -1 },
  right: { rawDx: 0, rawDy: 1 },
};

function offsetPosition(base: Placement, direction: Direction, px: number): Placement {
  const d = DIRECTION_RAW_DELTA[direction];
  const vis = rawDeltaToVisual(d.rawDx * px, d.rawDy * px);
  return movePlacement(base, vis.x, vis.y);
}

// Visual distance of each split piece from the block's former center: far enough that pieces do
// not overlap at default sizes, close enough that they still read as one cluster.
const SPREAD_PX = 46;

/** The preset patch that splits a combined D-pad or face block into four pieces around it. */
export function splitClusterPatch(preset: CustomPreset, which: 'dpad' | 'face'): Partial<CustomPreset> {
  const spread = (base: Placement, dir: Direction) => offsetPosition(base, dir, SPREAD_PX);
  if (which === 'dpad') {
    const base = preset.positions.dpad;
    return {
      dpadMode: 'separate',
      positions: {
        ...preset.positions,
        dpadUp: spread(base, 'up'),
        dpadDown: spread(base, 'down'),
        dpadLeft: spread(base, 'left'),
        dpadRight: spread(base, 'right'),
      },
    };
  }
  const base = preset.positions.face;
  return {
    faceMode: 'separate',
    positions: {
      ...preset.positions,
      // Matches FaceButtons' diamond: Y top, X left, B right, A bottom.
      faceY: spread(base, 'up'),
      faceA: spread(base, 'down'),
      faceX: spread(base, 'left'),
      faceB: spread(base, 'right'),
    },
  };
}

/** Inline CSS custom properties for the few runtime values (sizes, positions) the stylesheet reads. */
export function cssVars(vars: Record<`--${string}`, string | number>): React.CSSProperties {
  return vars as React.CSSProperties;
}

/** A pixel length for a CSS custom property. */
export const px = (n: number) => `${n}px`;

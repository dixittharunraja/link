import React from 'react';
import { t } from '../../i18n';
import type { ActiveModes } from '../../types/joystick';
import { BTN, TRIGGER_RANGE, cssVars, px, type Direction } from './geometry';
import { TouchButton } from './TouchButton';
import { StickPad } from './StickPad';
import { SteeringWheel, TriggerDragPad } from './AnalogControls';
import type { PadInput } from './useJoystickSession';
import '../../i18n/en/joystick';

// Gamepad pieces shared by the built-in and custom layouts. `s` is a custom layout's per-control
// scale; built-in layouts use 1.

export type Skin = 'xbox' | 'ps';
export type Face = 'a' | 'b' | 'x' | 'y';

const DPAD: Record<Direction, { bit: number; glyph: string }> = {
  up: { bit: BTN.DPadUp, glyph: '▲' },
  down: { bit: BTN.DPadDown, glyph: '▼' },
  left: { bit: BTN.DPadLeft, glyph: '◀' },
  right: { bit: BTN.DPadRight, glyph: '▶' },
};

const FACE_BITS: Record<Face, number> = { a: BTN.A, b: BTN.B, x: BTN.X, y: BTN.Y };
export const FACE_LABELS: Record<Skin, Record<Face, string>> = {
  xbox: { a: 'A', b: 'B', x: 'X', y: 'Y' },
  ps: { a: '✕', b: '○', x: '□', y: '△' },
};
const FACE_COLOR_CLASS: Record<Skin, Record<Face, string>> = {
  xbox: { a: 'jo-face--green', b: 'jo-face--red', x: 'jo-face--blue', y: 'jo-face--yellow' },
  ps: { a: 'jo-face--blue', b: 'jo-face--red', x: 'jo-face--pink', y: 'jo-face--green' },
};

// Grid cell per piece in the combined blocks: a diamond around an empty centre.
const CROSS_ORDER: { dir: Direction; face: Face }[] = [
  { dir: 'up', face: 'y' }, { dir: 'left', face: 'x' }, { dir: 'right', face: 'b' }, { dir: 'down', face: 'a' },
];

const DPAD_CELL = 44;
const DPAD_FONT = 15;
const FACE_CELL = 48;
const FACE_FONT = 16;

const hold = (pad: PadInput, bit: number) => ({ bit, onDown: () => pad.button(bit, true), onUp: () => pad.button(bit, false) });

interface PieceProps {
  pad: PadInput;
  s?: number;
}

/** The combined D-pad or face block: four buttons in a 3x3 grid. */
const Cross: React.FC<{ cell: number; font: number; children: React.ReactNode }> = ({ cell, font, children }) => (
  <div className="jo-cross" style={cssVars({ '--jo-cell': px(cell), '--jo-fs': px(font) })}>{children}</div>
);

export const Dpad: React.FC<PieceProps> = ({ pad, s = 1 }) => (
  <Cross cell={DPAD_CELL * s} font={DPAD_FONT * s}>
    {CROSS_ORDER.map(({ dir }) => (
      <TouchButton key={dir} className={`jo-cell-${dir}`} {...hold(pad, DPAD[dir].bit)}>{DPAD[dir].glyph}</TouchButton>
    ))}
  </Cross>
);

export const FaceButtons: React.FC<PieceProps & { skin: Skin }> = ({ pad, skin, s = 1 }) => (
  <Cross cell={FACE_CELL * s} font={FACE_FONT * s}>
    {CROSS_ORDER.map(({ dir, face }) => (
      <TouchButton key={face} round className={`jo-cell-${dir} ${FACE_COLOR_CLASS[skin][face]}`} {...hold(pad, FACE_BITS[face])}>
        {FACE_LABELS[skin][face]}
      </TouchButton>
    ))}
  </Cross>
);

/** A single D-pad direction, for a custom preset whose dpadMode is 'separate'. */
export const DpadPiece: React.FC<PieceProps & { dir: Direction }> = ({ pad, dir, s = 1 }) => (
  <TouchButton style={cssVars({ '--jo-w': px(DPAD_CELL * s), '--jo-h': px(DPAD_CELL * s), '--jo-fs': px(DPAD_FONT * s) })} {...hold(pad, DPAD[dir].bit)}>
    {DPAD[dir].glyph}
  </TouchButton>
);

/** A single face button, for a custom preset whose faceMode is 'separate'. */
export const FacePiece: React.FC<PieceProps & { skin: Skin; face: Face }> = ({ pad, skin, face, s = 1 }) => (
  <TouchButton
    round
    className={FACE_COLOR_CLASS[skin][face]}
    style={cssVars({ '--jo-w': px(FACE_CELL * s), '--jo-h': px(FACE_CELL * s), '--jo-fs': px(FACE_FONT * s) })}
    {...hold(pad, FACE_BITS[face])}
  >
    {FACE_LABELS[skin][face]}
  </TouchButton>
);

interface SizedProps {
  pad: PadInput;
  w: number;
  h: number;
}

export const Shoulder: React.FC<SizedProps & { which: 'lb' | 'rb' }> = ({ pad, which, w, h }) => (
  <TouchButton style={cssVars({ '--jo-w': px(w), '--jo-h': px(h) })} {...hold(pad, which === 'lb' ? BTN.LeftShoulder : BTN.RightShoulder)}>
    {which === 'lb' ? t('joystick.cap.lb') : t('joystick.cap.rb')}
  </TouchButton>
);

/** LT or RT. Its mode (tap, pull, push) and sensitivity are per trigger and apply to every layout. */
export const Trigger: React.FC<SizedProps & { which: 'lt' | 'rt'; modes: ActiveModes }> = ({ pad, which, w, h, modes }) => {
  const mode = which === 'lt' ? modes.ltMode : modes.rtMode;
  const label = which === 'lt' ? t('joystick.cap.lt') : t('joystick.cap.rt');
  if (mode === 'tap') {
    return (
      <TouchButton
        style={cssVars({ '--jo-w': px(w), '--jo-h': px(h) })}
        onDown={() => pad.set({ [which]: TRIGGER_RANGE })}
        onUp={() => pad.set({ [which]: 0 })}
      >
        {label}
      </TouchButton>
    );
  }
  return (
    <TriggerDragPad
      label={label}
      width={w}
      height={h}
      invert={mode === 'push'}
      sensitivity={which === 'lt' ? modes.ltSensitivity : modes.rtSensitivity}
      onChange={(v) => pad.set({ [which]: v })}
    />
  );
};

/** SELECT (Back) or START; fixed in the system controls, never draggable. */
export const MenuButton: React.FC<PieceProps & { which: 'select' | 'start' }> = ({ pad, which, s = 1 }) => (
  <TouchButton
    style={cssVars({ '--jo-w': px(48 * s), '--jo-h': px(30 * s), '--jo-fs': px(10 * s) })}
    {...hold(pad, which === 'select' ? BTN.Back : BTN.Start)}
  >
    {which === 'select' ? t('joystick.cap.select') : t('joystick.cap.start')}
  </TouchButton>
);

/** The LS slot: a stick, or a steering wheel when the layout's lsMode is 'steer'. `wheelDiameter`
 *  sizes the wheel only: the built-in Driving layout has a larger wheel than stick. */
export const LeftStick: React.FC<{ pad: PadInput; modes: ActiveModes; diameter?: number; wheelDiameter?: number }> = ({ pad, modes, diameter = 136, wheelDiameter = diameter }) => (
  modes.lsMode === 'steer'
    ? <SteeringWheel diameter={wheelDiameter} sensitivity={modes.steeringSensitivity} onChange={(x) => pad.set({ lx: x, ly: 0 })} />
    : (
      <StickPad
        label={t('joystick.cap.ls')}
        diameter={diameter}
        sensitivity={modes.lsSensitivity}
        onChange={(x, y) => pad.set({ lx: x, ly: y })}
        onClick={(down) => pad.button(BTN.LeftThumb, down)}
      />
    )
);

export const RightStick: React.FC<{ pad: PadInput; modes: ActiveModes; diameter?: number }> = ({ pad, modes, diameter }) => (
  <StickPad
    label={t('joystick.cap.rs')}
    diameter={diameter}
    sensitivity={modes.rsSensitivity}
    onChange={(x, y) => pad.set({ rx: x, ry: y })}
    onClick={(down) => pad.button(BTN.RightThumb, down)}
  />
);

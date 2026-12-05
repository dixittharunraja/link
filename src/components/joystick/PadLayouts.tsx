import React from 'react';
import { t } from '../../i18n';
import type { ActiveModes, ControlId, CustomPreset, Placement } from '../../types/joystick';
import { FREE_RESIZE_IDS } from './geometry';
import { DraggableControl } from './DraggableControl';
import {
  Dpad, DpadPiece, FaceButtons, FacePiece, LeftStick, MenuButton, RightStick, Shoulder, Trigger, type Skin,
} from './PadControls';
import type { PadInput } from './useJoystickSession';
import '../../i18n/en/tools';
import '../../i18n/en/joystick';

interface SystemControlsProps {
  pad: PadInput;
  editing: boolean;
  onExit: () => void;
  onDoneEditing: () => void;
  onOpenSettings: () => void;
}

/** Select, Start, Exit and the Settings button (see JoystickSettingsModal). Not draggable in
 *  custom layouts, so Exit is always easy to find; pinned top-center in every layout. */
export const SystemControls: React.FC<SystemControlsProps> = ({ pad, editing, onExit, onDoneEditing, onOpenSettings }) => (
  <div className="jo-system-dock">
    <div className="jo-system">
      <div className="jo-system-row">
        <MenuButton pad={pad} which="select" />
        <button type="button" className="jo-exit" onClick={onExit}>{t('tools.joy.exit')}</button>
        <MenuButton pad={pad} which="start" />
      </div>
      <div className="jo-system-modes">
        {editing ? (
          // Editing happens with the settings modal closed, so the Done button lives here.
          <button type="button" className="jo-mode-btn jo-mode-btn--done" onClick={onDoneEditing}>{t('tools.joy.doneEditing')}</button>
        ) : (
          <button type="button" className="jo-mode-btn jo-mode-btn--icon" onClick={onOpenSettings}>
            <svg aria-hidden="true" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
            </svg>
            {t('nav.settings')}
          </button>
        )}
      </div>
    </div>
  </div>
);

interface LayoutProps {
  pad: PadInput;
  skin: Skin;
  modes: ActiveModes;
}

// The landscape height is the phone's physical width (often ~380-420px), and anything taller is
// clipped by .landscape-overlay's overflow:hidden. The built-in layouts therefore use horizontal
// bands; custom layouts position controls in percentages instead.

/** Classic: LT+LB and RT+RB on top, sharing the band with the system controls; sticks, D-pad and
 *  face buttons side by side below, so each row is one control (~150px) tall. */
export const ClassicLayout: React.FC<LayoutProps> = ({ pad, skin, modes }) => (
  <>
    <div className="jo-band jo-band--classic-top">
      <div className="jo-row jo-gap-6">
        <Trigger pad={pad} which="lt" w={80} h={104} modes={modes} />
        <Shoulder pad={pad} which="lb" w={80} h={104} />
      </div>
      <div className="jo-row jo-gap-6">
        <Shoulder pad={pad} which="rb" w={80} h={104} />
        <Trigger pad={pad} which="rt" w={80} h={104} modes={modes} />
      </div>
    </div>
    <div className="jo-band jo-band--main">
      <div className="jo-row jo-gap-14">
        <LeftStick pad={pad} modes={modes} wheelDiameter={136} />
        <Dpad pad={pad} />
      </div>
      <div className="jo-row jo-gap-14">
        <FaceButtons pad={pad} skin={skin} />
        <RightStick pad={pad} modes={modes} />
      </div>
    </div>
  </>
);

/** Driving: LB and RB on top (width:100% keeps them left-aligned, since .landscape-overlay centers
 *  its children); the LS slot and D-pad on the left, a smaller RS above the face buttons and LT/RT
 *  pedals on the right. */
export const DrivingLayout: React.FC<LayoutProps> = ({ pad, skin, modes }) => (
  <>
    <div className="jo-band jo-band--driving-top">
      <Shoulder pad={pad} which="lb" w={56} h={64} />
      <Shoulder pad={pad} which="rb" w={56} h={64} />
    </div>
    <div className="jo-band jo-band--main jo-band--driving">
      <div className="jo-row jo-gap-14">
        <LeftStick pad={pad} modes={modes} wheelDiameter={150} />
        <Dpad pad={pad} />
      </div>
      <div className="jo-column">
        <RightStick pad={pad} modes={modes} diameter={106} />
        <div className="jo-row jo-gap-12">
          <FaceButtons pad={pad} skin={skin} />
          <Trigger pad={pad} which="lt" w={66} h={130} modes={modes} />
          <Trigger pad={pad} which="rt" w={66} h={130} modes={modes} />
        </div>
      </div>
    </div>
  </>
);

type PieceRenderer = (p: Placement) => React.ReactNode;

/** The controls a custom preset shows, keyed by the ControlId whose placement positions them. */
function customPieces({ pad, skin, modes }: LayoutProps, preset: CustomPreset): [ControlId, PieceRenderer][] {
  const dpad: [ControlId, PieceRenderer][] = preset.dpadMode === 'separate'
    ? ([['dpadUp', 'up'], ['dpadDown', 'down'], ['dpadLeft', 'left'], ['dpadRight', 'right']] as const)
      .map(([id, dir]) => [id, (p) => <DpadPiece pad={pad} dir={dir} s={p.sx} />])
    : [['dpad', (p) => <Dpad pad={pad} s={p.sx} />]];
  const face: [ControlId, PieceRenderer][] = preset.faceMode === 'separate'
    ? ([['faceY', 'y'], ['faceX', 'x'], ['faceB', 'b'], ['faceA', 'a']] as const)
      .map(([id, f]) => [id, (p) => <FacePiece pad={pad} skin={skin} face={f} s={p.sx} />])
    : [['face', (p) => <FaceButtons pad={pad} skin={skin} s={p.sx} />]];
  return [
    ['ls', (p) => <LeftStick pad={pad} modes={modes} diameter={136 * p.sx} />],
    ['rs', (p) => <RightStick pad={pad} modes={modes} diameter={136 * p.sx} />],
    ...dpad,
    ...face,
    ['lb', (p) => <Shoulder pad={pad} which="lb" w={80 * p.sx} h={104 * p.sy} />],
    ['rb', (p) => <Shoulder pad={pad} which="rb" w={80 * p.sx} h={104 * p.sy} />],
    ['lt', (p) => <Trigger pad={pad} which="lt" w={80 * p.sx} h={104 * p.sy} modes={modes} />],
    ['rt', (p) => <Trigger pad={pad} which="rt" w={80 * p.sx} h={104 * p.sy} modes={modes} />],
  ];
}

interface CustomLayoutProps extends LayoutProps {
  preset: CustomPreset;
  editing: boolean;
  onPlacementChange: (id: ControlId, p: Placement) => void;
}

/** A custom preset: every control placed by percentage, draggable and resizable while editing. */
export const CustomLayout: React.FC<CustomLayoutProps> = ({ preset, editing, onPlacementChange, ...layout }) => (
  <div className="jo-custom">
    {customPieces(layout, preset).map(([id, render]) => (
      <DraggableControl
        key={id}
        placement={preset.positions[id]}
        editing={editing}
        freeResize={FREE_RESIZE_IDS.has(id)}
        onChange={(p) => onPlacementChange(id, p)}
      >
        {render(preset.positions[id])}
      </DraggableControl>
    ))}
    {editing && <div className="jo-edit-hint">{t('joystick.editHint')}</div>}
  </div>
);

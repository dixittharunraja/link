import React, { useEffect, useState } from 'react';
import { t } from '../i18n';
import { useLandscapeOrientation } from '../hooks/useLandscapeOrientation';
import { isBuiltinLayout, type ActiveModes, type ControlId, type CustomPreset, type JoystickLayout, type Placement } from '../types/joystick';
import { setTransformDelta, splitClusterPatch } from './joystick/geometry';
import { useJoystickSession } from './joystick/useJoystickSession';
import { ClassicLayout, CustomLayout, DrivingLayout, SystemControls } from './joystick/PadLayouts';
import { JoystickSettingsModal } from './joystick/JoystickSettingsModal';
import type { Skin } from './joystick/PadControls';
import { TurboBits } from './joystick/TouchButton';
import type { TurboSettings } from '../types/joystick';
import './joystick/joystick.css';
import '../i18n/en/tools';

interface JoystickOverlayProps {
  // IP of the PC to control; joystick sessions are addressed by IP, not device id
  // (see src-tauri/src/core/joystick.rs).
  host: string;
  skin: Skin;
  onSkinChange: (skin: Skin) => void;
  // Global rather than per-layout: it is a preference about the phone, not a control scheme.
  haptics: boolean;
  onHapticsChange: (haptics: boolean) => void;
  // Global too: which buttons repeat while held, and how fast.
  turbo: TurboSettings;
  onTurboChange: (turbo: TurboSettings) => void;
  // 'classic', 'driving', or a customPresets[].id.
  layout: JoystickLayout;
  onLayoutChange: (layout: JoystickLayout) => void;
  // Modes of the active layout. Built-in layouts keep their own modes too; useJoystickSettings
  // resolves where each layout's modes are stored.
  modes: ActiveModes;
  onModesChange: (patch: Partial<ActiveModes>) => void;
  customPresets: CustomPreset[];
  /** Creates a preset by duplicating the active one (built-ins seed from their approximate
   *  default positions) and switches to it. */
  onCreatePreset: () => void;
  onDeletePreset: (id: string) => void;
  onRenamePreset: (id: string, name: string) => void;
  onUpdatePreset: (id: string, patch: Partial<CustomPreset>) => void;
  onClose: () => void;
  // Called when the session ends without the user tapping Exit (kicked, host driver failure,
  // heartbeat timeout), so JoystickTab.tsx can show the reason.
  onDisconnected: (reason: string) => void;
}

/** The full-screen touch gamepad a phone shows while it controls a PC. */
const JoystickOverlay: React.FC<JoystickOverlayProps> = ({
  host, skin, onSkinChange, haptics, onHapticsChange, turbo, onTurboChange, layout, onLayoutChange, modes, onModesChange,
  customPresets, onCreatePreset, onDeletePreset, onRenamePreset, onUpdatePreset, onClose, onDisconnected,
}) => {
  const { className, transformDelta } = useLandscapeOrientation();
  const [editing, setEditing] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const pad = useJoystickSession({ host, haptics, turbo, editing, onClose, onDisconnected });

  // Keeps the touch controls' raw-to-visual mapping in sync with the current landscape orientation.
  useEffect(() => {
    setTransformDelta(transformDelta);
  }, [transformDelta]);

  // Null on a built-in layout.
  const activePreset = isBuiltinLayout(layout) ? null : customPresets.find((p) => p.id === layout) ?? null;

  // Leaves edit mode when the active layout stops being a custom preset.
  const isCustom = customPresets.some((p) => p.id === layout);
  useEffect(() => {
    if (!isCustom) setEditing(false);
  }, [isCustom]);

  const setPlacement = (id: ControlId, p: Placement) => {
    if (activePreset) onUpdatePreset(activePreset.id, { positions: { ...activePreset.positions, [id]: p } });
  };

  // The combined block's position is kept while split, so combining restores it where it was.
  const combineCluster = (which: 'dpad' | 'face') => {
    if (activePreset) onUpdatePreset(activePreset.id, which === 'dpad' ? { dpadMode: 'combined' } : { faceMode: 'combined' });
  };
  const splitCluster = (which: 'dpad' | 'face') => {
    if (activePreset) onUpdatePreset(activePreset.id, splitClusterPatch(activePreset, which));
  };

  const layoutProps = { pad, skin, modes };
  return (
    <div
      id="joystickSurface"
      className={className ? `${className} jo-surface` : 'jo-surface'}
      role="application"
      aria-roledescription={t('tools.joy.surfaceRole')}
      aria-label={t('tools.joystick.title')}
    >
      <SystemControls
        pad={pad}
        editing={editing}
        onExit={onClose}
        onDoneEditing={() => setEditing(false)}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      <TurboBits.Provider value={turbo.buttons}>
        {activePreset ? (
          <CustomLayout {...layoutProps} preset={activePreset} editing={editing} onPlacementChange={setPlacement} />
        ) : layout === 'driving' ? (
          <DrivingLayout {...layoutProps} />
        ) : (
          <ClassicLayout {...layoutProps} />
        )}
      </TurboBits.Provider>

      {settingsOpen && (
        <JoystickSettingsModal
          skin={skin}
          onSkinChange={onSkinChange}
          haptics={haptics}
          onHapticsChange={onHapticsChange}
          turbo={turbo}
          onTurboChange={onTurboChange}
          layout={layout}
          onLayoutChange={onLayoutChange}
          modes={modes}
          onModesChange={onModesChange}
          customPresets={customPresets}
          activePreset={activePreset}
          onCreatePreset={onCreatePreset}
          onDeletePreset={onDeletePreset}
          onRenamePreset={onRenamePreset}
          onUpdatePreset={onUpdatePreset}
          onEditPreset={(id) => { onLayoutChange(id); setSettingsOpen(false); setEditing(true); }}
          onSplitCluster={splitCluster}
          onCombineCluster={combineCluster}
          onClose={() => setSettingsOpen(false)}
        />
      )}
    </div>
  );
};

export default JoystickOverlay;

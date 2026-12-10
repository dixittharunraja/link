import React, { useId, useRef } from 'react';
import { t } from '../../i18n';
import { useDialogFocus } from '../../hooks/useDialogFocus';
import { useEscapeAndBack } from '../../hooks/useEscapeAndBack';
import { isBuiltinLayout, type ActiveModes, type CustomPreset, type TurboSettings } from '../../types/joystick';
import { TurboSection } from './TurboSettings';
import { ChoiceButtons, SettingsSection } from './SettingsParts';
import { PresetList, builtinLayoutName } from './PresetList';
import { ClusterLayout, ControlModes } from './ControlModes';
import type { Skin } from './PadControls';
import '../../i18n/en/tools';

export interface JoystickSettingsModalProps {
  skin: Skin;
  onSkinChange: (skin: Skin) => void;
  haptics: boolean;
  onHapticsChange: (haptics: boolean) => void;
  turbo: TurboSettings;
  onTurboChange: (turbo: TurboSettings) => void;
  layout: string;
  onLayoutChange: (layout: string) => void;
  modes: ActiveModes;
  onModesChange: (patch: Partial<ActiveModes>) => void;
  customPresets: CustomPreset[];
  activePreset: CustomPreset | null;
  onCreatePreset: () => void;
  onDeletePreset: (id: string) => void;
  onRenamePreset: (id: string, name: string) => void;
  onUpdatePreset: (id: string, patch: Partial<CustomPreset>) => void;
  /** Activates the preset and enters edit mode. */
  onEditPreset: (id: string) => void;
  onSplitCluster: (which: 'dpad' | 'face') => void;
  onCombineCluster: (which: 'dpad' | 'face') => void;
  onClose: () => void;
}

/**
 * Joystick settings sheet: presets, skin, haptics, trigger and stick modes with their sensitivity
 * for the active layout, and, for a custom preset, its cluster split controls. A modal over the
 * gamepad: focus stays inside, Escape/back closes it (not the whole gamepad).
 */
export const JoystickSettingsModal: React.FC<JoystickSettingsModalProps> = ({
  skin, onSkinChange, haptics, onHapticsChange, turbo, onTurboChange, layout, onLayoutChange, modes, onModesChange,
  customPresets, activePreset, onCreatePreset, onDeletePreset, onRenamePreset, onUpdatePreset, onEditPreset,
  onSplitCluster, onCombineCluster, onClose,
}) => {
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const titleId = useId();
  useDialogFocus(sheetRef);
  useEscapeAndBack(onClose);
  const layoutName = isBuiltinLayout(layout) ? builtinLayoutName(layout) : activePreset?.name || '';

  return (
    <div
      className="jo-backdrop"
      onClick={onClose}
      onTouchStart={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={sheetRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="jo-sheet"
        onClick={(e) => e.stopPropagation()}
        onTouchStart={(e) => e.stopPropagation()}
      >
        <div className="jo-spread">
          <h2 id={titleId} className="jo-sheet-title">{t('tools.joy.settingsTitle')}</h2>
          <button type="button" className="jo-small-btn jo-small-btn--close" onClick={onClose}>{t('common.close')}</button>
        </div>

        <SettingsSection title={t('tools.joy.skin')} titleId={`${titleId}-skin`}>
          <div role="group" aria-labelledby={`${titleId}-skin`} className="jo-inline">
            <ChoiceButtons<Skin>
              value={skin}
              options={[{ value: 'xbox', label: t('tools.joy.skinLetters') }, { value: 'ps', label: t('tools.joy.skinShapes') }]}
              onChange={onSkinChange}
            />
          </div>
          <div className="jo-join-hint">{t('tools.joy.skinNote')}</div>
        </SettingsSection>

        <SettingsSection title={t('tools.joy.haptics')} titleId={`${titleId}-haptics`}>
          <div role="group" aria-labelledby={`${titleId}-haptics`} className="jo-inline">
            <ChoiceButtons
              value={haptics ? 'on' : 'off'}
              options={[{ value: 'on', label: t('tools.on') }, { value: 'off', label: t('tools.off') }]}
              onChange={(v) => onHapticsChange(v === 'on')}
            />
          </div>
        </SettingsSection>

        <TurboSection titleId={`${titleId}-turbo`} skin={skin} turbo={turbo} onChange={onTurboChange} />

        <PresetList
          layout={layout}
          customPresets={customPresets}
          onLayoutChange={onLayoutChange}
          onCreatePreset={onCreatePreset}
          onDeletePreset={onDeletePreset}
          onRenamePreset={onRenamePreset}
          onEditPreset={onEditPreset}
        />

        <ControlModes layoutName={layoutName} modes={modes} onModesChange={onModesChange} />

        {activePreset && (
          <ClusterLayout preset={activePreset} onSplit={onSplitCluster} onCombine={onCombineCluster} onUpdatePreset={onUpdatePreset} />
        )}
      </div>
    </div>
  );
};

import React from 'react';
import { t } from '../../i18n';
import { DEFAULT_CUSTOM_LAYOUT, type ActiveModes, type CustomPreset } from '../../types/joystick';
import { ChoiceButtons, SensitivityRow, SettingRow, SettingsSection } from './SettingsParts';
import '../../i18n/en/tools';
import '../../i18n/en/joystick';

type TriggerMode = ActiveModes['ltMode'];
type LsMode = ActiveModes['lsMode'];

const triggerOptions = (): { value: TriggerMode; label: string }[] => [
  { value: 'tap', label: t('joystick.mode.tap') },
  { value: 'pull', label: t('joystick.mode.pull') },
  { value: 'push', label: t('joystick.mode.push') },
];

interface ControlModesProps {
  /** The layout these modes belong to, as shown in the heading. */
  layoutName: string;
  modes: ActiveModes;
  onModesChange: (patch: Partial<ActiveModes>) => void;
}

/** Trigger and stick modes with their sensitivity, for the active layout. */
export const ControlModes: React.FC<ControlModesProps> = ({ layoutName, modes, onModesChange }) => {
  const feel = (control: string) => t('joystick.feel', { control });
  const lt = t('joystick.cap.lt');
  const rt = t('joystick.cap.rt');
  const ls = t('joystick.cap.ls');
  const lsOptions: { value: LsMode; label: string }[] = [
    { value: 'stick', label: t('joystick.mode.stick') },
    { value: 'steer', label: t('joystick.mode.steer') },
  ];
  return (
    <SettingsSection title={t('tools.joy.controlsFor', { name: layoutName })}>
      <div className="jo-stack jo-stack--10">
        <SettingRow label={lt}>
          <ChoiceButtons value={modes.ltMode} options={triggerOptions()} onChange={(ltMode) => onModesChange({ ltMode })} />
        </SettingRow>
        {modes.ltMode !== 'tap' && (
          <SensitivityRow label={feel(lt)} value={modes.ltSensitivity} onChange={(v) => onModesChange({ ltSensitivity: v })} />
        )}
        <SettingRow label={rt}>
          <ChoiceButtons value={modes.rtMode} options={triggerOptions()} onChange={(rtMode) => onModesChange({ rtMode })} />
        </SettingRow>
        {modes.rtMode !== 'tap' && (
          <SensitivityRow label={feel(rt)} value={modes.rtSensitivity} onChange={(v) => onModesChange({ rtSensitivity: v })} />
        )}
        <SettingRow label={ls}>
          <ChoiceButtons value={modes.lsMode} options={lsOptions} onChange={(lsMode) => onModesChange({ lsMode })} />
        </SettingRow>
        {modes.lsMode === 'steer' ? (
          <SensitivityRow label={feel(ls)} value={modes.steeringSensitivity} onChange={(v) => onModesChange({ steeringSensitivity: v })} />
        ) : (
          <SensitivityRow label={feel(ls)} hint={t('tools.joy.feelHint')} value={modes.lsSensitivity} onChange={(v) => onModesChange({ lsSensitivity: v })} />
        )}
        {/* RS is always a stick, so it only has a sensitivity. */}
        <SensitivityRow label={feel(t('joystick.cap.rs'))} hint={t('tools.joy.feelHint')} value={modes.rsSensitivity} onChange={(v) => onModesChange({ rsSensitivity: v })} />
        <div className="jo-help">{t('tools.joy.feelHelp')}</div>
      </div>
    </SettingsSection>
  );
};

type Cluster = 'dpad' | 'face';
type ClusterMode = CustomPreset['dpadMode'];

interface ClusterLayoutProps {
  preset: CustomPreset;
  onSplit: (which: Cluster) => void;
  onCombine: (which: Cluster) => void;
  onUpdatePreset: (id: string, patch: Partial<CustomPreset>) => void;
}

/** A custom preset's D-pad and face-button split, and a reset to the default positions. */
export const ClusterLayout: React.FC<ClusterLayoutProps> = ({ preset, onSplit, onCombine, onUpdatePreset }) => {
  const options: { value: ClusterMode; label: string }[] = [
    { value: 'combined', label: t('tools.joy.combined') },
    { value: 'separate', label: t('tools.joy.separate') },
  ];
  const change = (which: Cluster) => (mode: ClusterMode) => (mode === 'separate' ? onSplit(which) : onCombine(which));
  return (
    <SettingsSection title={t('tools.joy.layout')}>
      <div className="jo-stack jo-stack--8">
        <SettingRow label={t('joystick.dpad')}>
          <ChoiceButtons value={preset.dpadMode} options={options} onChange={change('dpad')} />
        </SettingRow>
        <SettingRow label={t('tools.joy.faceButtons')}>
          <ChoiceButtons value={preset.faceMode} options={options} onChange={change('face')} />
        </SettingRow>
        <button
          type="button"
          className="jo-small-btn jo-small-btn--start"
          onClick={() => onUpdatePreset(preset.id, { positions: DEFAULT_CUSTOM_LAYOUT, dpadMode: 'combined', faceMode: 'combined' })}
        >
          {t('tools.joy.resetPositions')}
        </button>
      </div>
    </SettingsSection>
  );
};

import React from 'react';
import { cameraManager, useCameraManager } from '../../utils/cameraManager';
import ToggleRow from '../ToggleRow';
import { CustomSelect } from '../CustomSelect';
import { t } from '../../i18n';
import '../../i18n/en/settings';
import { SettingRow } from './SettingRow';
import './settings.css';

type CameraSnapshot = ReturnType<typeof useCameraManager>;

/** The phones offered as the camera; a pinned phone that is not connected stays listed, so the choice is not silently lost. */
function phoneOptions(camera: CameraSnapshot) {
  const pinnedMissing = !!camera.preferredPhone && !camera.phones.some((p) => p.id === camera.preferredPhone);
  return [
    { value: '', label: t('settings.automaticLast') },
    ...camera.phones.map((p) => ({ value: p.id, label: p.name })),
    ...(pinnedMissing ? [{ value: camera.preferredPhone, label: t('settings.pinnedPhone') }] : []),
  ];
}

/** Virtual webcam (desktop only): a connected phone's camera shows up in other programs on demand. Rows only;
 *  the Settings page puts them in its "Camera & video" group. */
export const WebcamSection: React.FC<{ camera: CameraSnapshot }> = ({ camera }) => (
  <>
      <ToggleRow
        title={t('settings.webcamToggle')}
        description={t('settings.webcamHint', { name: camera.cameraName })}
        checked={camera.virtualEnabled}
        onChange={(on) => void cameraManager.setVirtualEnabled(on)}
      />
      {camera.virtualEnabled && (
        <SettingRow
          title={t('settings.webcamPhone')}
          description={
            camera.phones.length === 0
              ? t('settings.webcamNoPhone')
              : t('settings.webcamUsing', { name: camera.phones.find((p) => p.id === camera.activePhone)?.name ?? '—' })
          }
        >
          <CustomSelect
            value={camera.preferredPhone}
            onChange={(id) => cameraManager.setPreferredPhone(id)}
            disabled={camera.phones.length === 0}
            placeholder={t('settings.automatic')}
            ariaLabel={t('settings.webcamPhone')}
            options={phoneOptions(camera)}
            className="set-select"
          />
        </SettingRow>
      )}
    {camera.virtualError && <div role="alert" className="set-error">{camera.virtualError}</div>}
  </>
);

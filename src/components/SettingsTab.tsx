import React, { useState } from 'react';
import { errorMessage } from '../utils/errors';
import { useCameraManager } from '../utils/cameraManager';
import { DEVICE_NAME_MAX } from '../utils/deviceName';
import { IS_TV } from '../utils/platform';
import { toast } from '../utils/toast';
import ToggleRow from './ToggleRow';
import { t } from '../i18n';
import '../i18n/en/settings';
import { SettingRow, Segmented, SettingsGroup } from './settings/SettingRow';
import { PermissionRow } from './settings/PermissionRow';
import { AccentRow } from './settings/AccentRow';
import { AwaySection } from './settings/AwaySection';
import { WebcamSection } from './settings/WebcamSection';
import { VideoSection, useH264 } from './settings/VideoSection';
import { AboutSection } from './settings/AboutSection';
import { BlocklistModal } from './settings/BlocklistModal';
import './settings/settings.css';

// A TV runs on mains power, so it has no battery optimization to exempt Link from, and it stays where
// it is installed, so nobody locates it.
const TV_HIDDEN_PERMISSIONS = new Set(['batteryOpt', 'location']);

interface SettingsTabProps {
  deviceName: string;
  deviceId: string;
  ipAddress?: string;
  onRename: (newName: string) => Promise<void>;
  theme: string;
  onThemeToggle: (theme: string) => void;
  isMobile?: boolean;
  mobilePermissions?: Record<string, string>;
  onRequestMobilePermission?: (type: string) => void;
  screensaverInhibitEnabled?: boolean;
  onScreensaverInhibitToggle?: (enabled: boolean) => void;
  openAtLogin?: boolean;
  onOpenAtLoginToggle?: (enabled: boolean) => void;
  visibilityEnabled?: boolean;
  onVisibilityToggle?: (enabled: boolean) => void;
}

/** The device name, shown as a row with a Rename button that turns into an inline editor. */
const DeviceNameRow: React.FC<{ deviceName: string; onRename: (newName: string) => Promise<void> }> = ({ deviceName, onRename }) => {
  const [isRenaming, setIsRenaming] = useState(false);
  const [renameInput, setRenameInput] = useState(deviceName);

  const handleRenameSave = () => {
    const trimmed = renameInput.trim();
    if (!trimmed) return;
    onRename(trimmed).then(
      () => setIsRenaming(false),
      (err: unknown) => toast.error(t('settings.renameFailed', { reason: errorMessage(err) })),
    );
  };

  if (!isRenaming) {
    return (
      <SettingRow title={<span className="truncate set-block" title={deviceName}>{deviceName}</span>} description={t('settings.deviceNameHint')}>
        <button
          type="button"
          className="set-btn"
          onClick={() => {
            setRenameInput(deviceName);
            setIsRenaming(true);
          }}
          aria-label={t('settings.renameDevice')}
        >
          {t('settings.rename')}
        </button>
      </SettingRow>
    );
  }
  return (
    <div className="set-rename">
      <input
        type="text"
        className="set-rename-input"
        aria-label={t('settings.deviceName')}
        autoFocus
        value={renameInput}
        onChange={(e) => setRenameInput(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') handleRenameSave();
          else if (e.key === 'Escape') setIsRenaming(false);
        }}
        maxLength={DEVICE_NAME_MAX}
      />
      <div className="set-rename-actions">
        <button type="button" className="set-rename-btn" onClick={handleRenameSave} disabled={!renameInput.trim()}>
          {t('common.save')}
        </button>
        <button type="button" className="set-rename-btn set-rename-cancel" onClick={() => setIsRenaming(false)}>
          {t('common.cancel')}
        </button>
      </div>
    </div>
  );
};

const SettingsTab: React.FC<SettingsTabProps> = ({
  deviceName,
  onRename,
  theme,
  onThemeToggle,
  isMobile,
  mobilePermissions,
  onRequestMobilePermission,
  screensaverInhibitEnabled,
  onScreensaverInhibitToggle,
  openAtLogin,
  onOpenAtLoginToggle,
}) => {
  const camera = useCameraManager();
  // Asked on a PC only: the phone has no H.264 component.
  const h264 = useH264(!isMobile);
  const [showBlocklistModal, setShowBlocklistModal] = useState(false);
  const permissions = Object.entries(mobilePermissions || {}).filter(([key]) => !(IS_TV && TV_HIDDEN_PERMISSIONS.has(key)));

  return (
    <div id="tab-settings" className="tab-content active">
      {/* Five groups at most, each one card of rows under a small label. */}
      <SettingsGroup title={t('settings.general')}>
        <DeviceNameRow deviceName={deviceName} onRename={onRename} />
        <SettingRow title={t('settings.theme')} description={t('settings.themeHint')} below={isMobile}>
          <Segmented
            value={theme}
            label={t('settings.theme')}
            options={[['dark', t('settings.themeDark')], ['light', t('settings.themeLight')], ['system', t('settings.themeSystem')]] as const}
            onChange={onThemeToggle}
            fill={isMobile}
          />
        </SettingRow>
        <AccentRow />
        {isMobile && (
          <ToggleRow
            title={t('settings.startWithPhone')}
            description={t('settings.startWithPhoneHint')}
            checked={!!openAtLogin}
            onChange={(c) => onOpenAtLoginToggle?.(c)}
          />
        )}
      </SettingsGroup>

      {!isMobile && (
        <SettingsGroup title={t('settings.thisPc')}>
          <ToggleRow
            title={t('settings.openAtLogin')}
            description={t('settings.openAtLoginHint')}
            checked={!!openAtLogin}
            onChange={(c) => onOpenAtLoginToggle?.(c)}
          />
          <ToggleRow
            title={t('settings.keepAwake')}
            description={t('settings.keepAwakeHint')}
            checked={!!screensaverInhibitEnabled}
            onChange={(c) => onScreensaverInhibitToggle?.(c)}
          />
        </SettingsGroup>
      )}

      {isMobile && (
        <SettingsGroup title={t('settings.permissions')}>
          {permissions.map(([key, status]) => (
            <PermissionRow key={key} permKey={key} granted={status === 'granted'} onRequest={onRequestMobilePermission} />
          ))}
        </SettingsGroup>
      )}

      <SettingsGroup title={t('settings.networkPrivacy')}>
        <AwaySection isMobile={isMobile} />
        <SettingRow title={t('settings.blocklist')} description={t('settings.blocklistHint')}>
          <button type="button" className="set-btn" onClick={() => setShowBlocklistModal(true)} aria-label={t('settings.manageBlocklist')}>
            {t('settings.manage')}
          </button>
        </SettingRow>
      </SettingsGroup>

      {!isMobile && (camera.supported || h264.status?.supported) && (
        <SettingsGroup title={t('settings.cameraVideo')}>
          {camera.supported && <WebcamSection camera={camera} />}
          <VideoSection h264={h264} />
        </SettingsGroup>
      )}

      <AboutSection isMobile={!!isMobile} />

      {showBlocklistModal && <BlocklistModal onClose={() => setShowBlocklistModal(false)} />}
    </div>
  );
};

export default SettingsTab;

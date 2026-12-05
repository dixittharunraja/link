import type { PermissionKey } from '../types/link';
import React, { useRef } from 'react';
import { useDialogFocus } from '../hooks/useDialogFocus';
import { t } from '../i18n';
import '../i18n/en/control';
import ToggleRow from './ToggleRow';
import { ensureAndroidPermission } from '../utils/permissionPrompt';
import { useEscapeAndBack } from '../hooks/useEscapeAndBack';
import { ModalCloseButton } from './DialogCard';
import { link } from '../bridge/link';
import './dialogs/dialogs.css';

interface DevicePermissionsModalProps {
  deviceName: string;
  localDeviceType?: string;
  getPermission: (permKey: PermissionKey) => boolean;
  setPermission: (permKey: PermissionKey, allowed: boolean) => void;
  onClose: () => void;
}

// Per-device permissions dialog, opened from ConnectionsTab.tsx.
const DevicePermissionsModal: React.FC<DevicePermissionsModalProps> = ({
  deviceName,
  localDeviceType,
  getPermission,
  setPermission,
  onClose,
}) => {
  useEscapeAndBack(onClose);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useDialogFocus(dialogRef);
  // The toggles control what the peer may do to, or receive from, this device, so they follow
  // the local device type rather than the peer's: input and commands run on a desktop, while
  // calls, notifications and the camera belong to a phone.
  const isLocalDesktop = localDeviceType !== 'phone';
  const isLocalMobile = localDeviceType === 'phone';

  // Android's own location grant, needed for "Allow Location" to work at all.
  const [locationAccess, setLocationAccess] = React.useState<{ granted: boolean; precise: boolean; background: boolean } | null>(null);
  const linkApi = link;
  const readLocationAccess = React.useCallback(async () => {
    try {
      if (linkApi.supports('locationAccess')) setLocationAccess(await linkApi.getLocationAccess());
    } catch {
      // Unknown: no hint is shown.
    }
  }, [linkApi]);
  React.useEffect(() => {
    if (isLocalMobile) void readLocationAccess();
  }, [isLocalMobile, readLocationAccess]);

  const onLocationToggle = async (allowed: boolean) => {
    setPermission('location', allowed);
    if (!allowed || !linkApi.isMobile) return;
    // Asked here, with an explanation first, rather than during setup. Declining leaves the toggle on; the
    // hint below offers to ask again.
    // Then "all the time", asked on its own because Android only offers it once location is granted, so a
    // lost phone can be found while it is locked.
    if (await ensureAndroidPermission('location')) await ensureAndroidPermission('backgroundLocation');
    await readLocationAccess();
  };

  // Turning on a feature that needs an Android permission this phone has not granted explains it and then
  // asks (prominent disclosure). If the user declines, the feature stays off. Off Android nothing is asked.
  const toggleWithPermission = async (permKey: PermissionKey, allowed: boolean, androidKeys: string[]) => {
    if (allowed) {
      for (const key of androidKeys) {
        if (!(await ensureAndroidPermission(key))) return;
      }
    }
    setPermission(permKey, allowed);
  };

  return (
    <div className="modal">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="device-permissions-title"
        tabIndex={-1}
        className="modal-content dlg-sheet dlg-perms"
      >
        <div className="dlg-sheet-head dlg-perms-head">
          <h2 id="device-permissions-title" className="dlg-sheet-title dlg-perms-title">
            {t('devices.perm.title', { name: deviceName })}
          </h2>
          <ModalCloseButton onClose={onClose} />
        </div>

        <div className="dlg-perms-list">
          {/* Clipboard only controls sending this device's clipboard; receiving is decided by the
              peer's own setting. */}
          <ToggleRow
            title={t('devices.perm.clipboard')}
            description={t('devices.perm.clipboardDesc')}
            checked={getPermission('clipboard')}
            onChange={(v) => setPermission('clipboard', v)}
          />

          {/* Low-risk features (lock, volume, media, presenter, touchpad, flashlight, DND) are
              always allowed for a paired device (UNGATED_KEYS in core/permissions.rs and
              LinkDevicePermissions.java), so they have no toggle. */}
          <ToggleRow
            title={t('devices.perm.files')}
            description={t('devices.perm.filesDesc')}
            checked={getPermission('fileaccess')}
            onChange={(v) => void toggleWithPermission('fileaccess', v, ['allFiles'])}
          />

          {/* Calls and notifications come from a phone, so only a phone shows these. */}
          {isLocalMobile && (
            <ToggleRow
              title={t('devices.perm.telephony')}
              description={t('devices.perm.telephonyDesc')}
              checked={getPermission('telephony')}
              onChange={(v) => void toggleWithPermission('telephony', v, ['phoneState', 'contacts'])}
            />
          )}

          {isLocalMobile && (
            <ToggleRow
              title={t('devices.perm.notifications')}
              description={t('devices.perm.notificationsDesc')}
              checked={getPermission('notification')}
              onChange={(v) => void toggleWithPermission('notification', v, ['notifications'])}
            />
          )}

          {/* Only desktops and TVs accept remote input (see the 'remoteinput' entry in
              DeviceControlPanel.tsx); isLocalDesktop means "not a phone". */}
          {isLocalDesktop && (
            <ToggleRow
              title={t('devices.perm.input')}
              description={t('devices.perm.inputDesc')}
              checked={getPermission('remoteinput')}
              onChange={(v) => void toggleWithPermission('remoteinput', v, ['accessibility'])}
            />
          )}

          {/* Camera sharing is phone-only. Off until turned on (Full control or here); the camera itself only runs while the
              paired device is using it. */}
          {isLocalMobile && (
            <ToggleRow
              title={t('devices.perm.camera')}
              description={t('devices.perm.cameraDesc')}
              checked={getPermission('camera')}
              onChange={(v) => setPermission('camera', v)}
            />
          )}

          {/* Part of the Recommended set. A phone also needs Android's location
              permission (asked during setup); turning this on asks for it if it is missing. */}
          {localDeviceType !== 'tv' && (
            <>
              <ToggleRow
                title={t('devices.perm.location')}
                description={isLocalMobile ? t('devices.perm.locationPhoneDesc') : t('devices.perm.locationPcDesc')}
                checked={getPermission('location')}
                onChange={(v) => void onLocationToggle(v)}
              />
              {getPermission('location') && locationAccess && !locationAccess.granted && (
                <div className="dlg-perms-hint">
                  {t('devices.perm.noLocationAccess')}{' '}
                  <button type="button" className="dlg-text-link" onClick={() => void onLocationToggle(true)}>
                    {t('devices.perm.allowLocation')}
                  </button>
                </div>
              )}
              {getPermission('location') && locationAccess?.granted && !locationAccess.background && (
                <div className="dlg-perms-hint">
                  {t('devices.perm.foregroundOnly')}{' '}
                  <button type="button" className="dlg-text-link" onClick={() => void onLocationToggle(true)}>
                    {t('devices.perm.allowAllTheTime')}
                  </button>
                </div>
              )}
              {getPermission('location') && locationAccess?.granted && !locationAccess.precise && (
                <div className="dlg-perms-hint">
                  {t('devices.perm.approximateOnly')}
                </div>
              )}
            </>
          )}

          <ToggleRow
            title={t('devices.perm.remoteControl')}
            description={t('devices.perm.remoteControlDesc')}
            checked={getPermission('remotecontrol')}
            onChange={(v) => setPermission('remotecontrol', v)}
          />

          {/* The virtual gamepad runs on a desktop; phones only send to it. */}
          {isLocalDesktop && (
            <ToggleRow
              title={t('devices.perm.joystick')}
              description={t('devices.perm.joystickDesc')}
              checked={getPermission('joystick')}
              onChange={(v) => setPermission('joystick', v)}
            />
          )}

          {/* Only a desktop runs whitelisted commands; Android can only trigger a peer's. */}
          {isLocalDesktop && (
            <ToggleRow
              title={t('devices.perm.commands')}
              description={t('devices.perm.commandsDesc')}
              checked={getPermission('runcommand')}
              onChange={(v) => setPermission('runcommand', v)}
            />
          )}
        </div>
      </div>
    </div>
  );
};

export default DevicePermissionsModal;

import React, { useState } from 'react';
import type { PeerDevice } from '../../types/peer';
import { DeviceIcon } from '../DeviceIcon';
import { BatteryIndicator } from '../BatteryIcon';
import { DEVICE_NAME_MAX } from '../../utils/deviceName';
import { t } from '../../i18n';
import '../../i18n/en/control';

interface PanelHeaderProps {
  device: PeerDevice;
  onClose: () => void;
  onRename?: (deviceId: string, newName: string) => void;
}

/** The panel's title row: status, device name (renamed in place), battery and close. */
export const PanelHeader: React.FC<PanelHeaderProps> = ({ device, onClose, onRename }) => {
  // The name being typed while renaming; null when not renaming.
  const [draft, setDraft] = useState<string | null>(null);

  const startRename = () => {
    if (onRename) setDraft(device.name);
  };
  const commitRename = () => {
    const name = draft?.trim();
    if (name) onRename?.(device.deviceId, name);
    setDraft(null);
  };
  const statusLabel = device.connected ? t('devices.panel.connected') : t('devices.offline');

  return (
    <div className="dc-header">
      {draft !== null ? (
        // Takes only the room left beside the battery and close button, so the row never overflows on a phone.
        <div className="dc-rename">
          <input
            type="text"
            className="dc-rename-input"
            aria-label={t('devices.panel.renameLabel')}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            maxLength={DEVICE_NAME_MAX}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                commitRename();
              } else if (e.key === 'Escape') {
                // Cancels the rename only; the panel stays open.
                e.stopPropagation();
                setDraft(null);
              }
            }}
            autoFocus
          />
          <button type="button" className="dc-rename-save" onClick={commitRename}>
            {t('common.save')}
          </button>
        </div>
      ) : (
        <div className="dc-title-wrap">
          <div className="dc-min0">
            <div className="dc-title-row">
              {device.trusted && (
                <span
                  className={`status-dot dc-status-dot ${device.connected ? 'status-active' : 'status-inactive'}`}
                  title={statusLabel}
                  role="img"
                  aria-label={statusLabel}
                />
              )}
              <DeviceIcon deviceType={device.deviceType} size={16} className="dc-device-icon" />
              <h2
                id="device-panel-title"
                className={`truncate dc-title${onRename ? ' dc-title--editable' : ''}`}
                title={device.name}
                onClick={startRename}
              >
                {device.name}
              </h2>
              {onRename && (
                <button
                  type="button"
                  className="dc-rename-btn"
                  onClick={startRename}
                  title={t('devices.panel.rename')}
                  aria-label={t('devices.panel.rename')}
                >
                  <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z" />
                  </svg>
                </button>
              )}
            </div>
          </div>
        </div>
      )}
      {/* Right side: the battery, then close. */}
      <div className="dc-header-end">
        {device.trusted && device.battery && device.deviceType !== 'tv' && (
          <BatteryIndicator level={device.battery.currentCharge} charging={device.battery.isCharging} />
        )}
        <button type="button" className="dc-close" onClick={onClose} aria-label={t('common.close')} title={t('common.close')}>
          <span aria-hidden="true">✕</span>
        </button>
      </div>
    </div>
  );
};

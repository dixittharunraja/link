import React from 'react';
import type { PeerDevice } from '../../types/peer';
import { DeviceIcon } from '../DeviceIcon';
import { BatteryIndicator } from '../BatteryIcon';
import { t } from '../../i18n';
import '../../i18n/en/control';

interface PanelHeaderProps {
  device: PeerDevice;
  onClose: () => void;
}

/** The panel's title row: status, device name, battery and close. Renaming is on the device's row in the list. */
export const PanelHeader: React.FC<PanelHeaderProps> = ({ device, onClose }) => {
  const statusLabel = device.connected ? t('devices.panel.connected') : t('devices.offline');

  return (
    <div className="dc-header">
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
              className="truncate dc-title"
              title={device.name}
            >
              {device.name}
            </h2>
          </div>
        </div>
      </div>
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

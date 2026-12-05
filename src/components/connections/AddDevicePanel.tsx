import React from 'react';
import { t, type MessageKey } from '../../i18n';
import { DeviceIcon } from '../DeviceIcon';
import { DialogCard, ModalCloseButton } from '../DialogCard';
import { IpScanField } from '../ModalDialog';
import type { NearbyDevice } from './peerLists';
import './connections.css';

const TYPE_LABEL: Record<string, MessageKey> = { phone: 'devices.typePhone', tv: 'devices.typeTv' };

interface NearbyListProps {
  devices: Array<[string, NearbyDevice]>;
  onPair: (id: string) => void;
}

/** Unpaired devices discovery heard on this network, each with a Pair button. */
const NearbyList: React.FC<NearbyListProps> = ({ devices, onPair }) => (
  <div className="conn-nearby">
    <h3 id="nearby-devices-title" className="conn-subtitle">{t('devices.nearby')}</h3>
    <div aria-labelledby="nearby-devices-title" aria-live="polite" className="conn-nearby-list">
      {devices.length === 0 ? (
        <div className="conn-nearby-empty">{t('devices.searchingNearby')}</div>
      ) : (
        devices.map(([id, info]) => {
          const type = t(TYPE_LABEL[info.deviceType] ?? 'devices.typePc');
          return (
            <div key={id} className="conn-nearby-item">
              <div className="conn-nearby-main">
                <span className="conn-nearby-icon">
                  <DeviceIcon deviceType={info.deviceType} size={15} />
                </span>
                <div className="conn-min0">
                  <div className="truncate conn-nearby-name" title={info.name}>{info.name}</div>
                  <div className="truncate conn-muted-small">
                    {info.ipAddress ? t('devices.nearbyDetail', { type, ip: info.ipAddress }) : type}
                  </div>
                </div>
              </div>
              <button
                type="button"
                className="conn-nearby-pair"
                aria-label={t('devices.pairNamed', { name: info.name })}
                onClick={() => onPair(id)}
              >
                {t('devices.pair')}
              </button>
            </div>
          );
        })
      )}
    </div>
  </div>
);

interface AddDevicePanelProps {
  ipInput: string;
  onIpInputChange: (value: string) => void;
  /** Connects to the typed address (and closes the dialog). */
  onConnectTyped: () => void;
  onScan: () => void;
  visibilityEnabled: boolean;
  onVisibilityToggle?: (enabled: boolean) => void;
  /** This device's pairing code, or null while it is being drawn. */
  qrDataUrl: string | null;
  nearby: Array<[string, NearbyDevice]>;
  onPairNearby: (id: string) => void;
  onClose: () => void;
}

/**
 * The Add device dialog. Pairing is open exactly while it is up (the QR's token lives only then), so it is a
 * dialog rather than a section of the page: open means pairing, closed means not. The QR comes first and
 * large, then nearby devices, then the rarer ways in: a typed address and the visibility switch.
 */
const AddDevicePanel: React.FC<AddDevicePanelProps> = ({
  ipInput,
  onIpInputChange,
  onConnectTyped,
  onScan,
  visibilityEnabled,
  onVisibilityToggle,
  qrDataUrl,
  nearby,
  onPairNearby,
  onClose,
}) => (
  <DialogCard onCancel={onClose} maxWidth="760px" ariaLabel={t('devices.addDevice')}>
    <div className="conn-add-dialog">
      <div className="conn-add-header">
        <h2 className="conn-add-title">{t('devices.addDevice')}</h2>
        <ModalCloseButton onClose={onClose} ariaLabel={t('devices.closeAddDevice')} />
      </div>

      {/* Two columns where there is room: the code on the left, the other ways in on the right. */}
      <div className="conn-add-grid">
        <div className="conn-qr">
          {qrDataUrl ? (
            <div className="conn-qr-frame">
              <img src={qrDataUrl} alt={t('devices.myQrAlt')} className="conn-qr-image" />
            </div>
          ) : (
            <div className="conn-qr-pending" role="status">{t('devices.generatingQr')}</div>
          )}
          <div className="conn-qr-hint">{t('devices.scanMyQrHint')}</div>
        </div>

        <div className="conn-add-column">
          <NearbyList devices={nearby} onPair={onPairNearby} />

          <div>
            <h3 className="conn-subtitle">{t('devices.addManually')}</h3>
            <div className="conn-add-manual">
              <IpScanField
                value={ipInput}
                onChange={onIpInputChange}
                onScanClick={onScan}
                onEnter={onConnectTyped}
                placeholder={t('devices.ipPlaceholder')}
              />
              <button type="button" className="conn-connect-btn" disabled={!ipInput.trim()} onClick={onConnectTyped}>
                {t('devices.connect')}
              </button>
            </div>
          </div>

          {onVisibilityToggle && (
            <div className="conn-visibility">
              <div className="conn-visibility-text">
                <div id="add-device-visibility" className="conn-visibility-label">{t('devices.visibility')}</div>
                <div id="add-device-visibility-desc" className="conn-muted-small">
                  {visibilityEnabled ? t('devices.visibilityOn') : t('devices.visibilityOff')}
                </div>
              </div>
              <label className="switch-container conn-visibility-switch">
                <span className="switch">
                  <input
                    type="checkbox"
                    role="switch"
                    aria-checked={visibilityEnabled}
                    aria-labelledby="add-device-visibility"
                    aria-describedby="add-device-visibility-desc"
                    checked={visibilityEnabled}
                    onChange={(e) => onVisibilityToggle(e.target.checked)}
                  />
                  <span className="slider" aria-hidden="true"></span>
                </span>
              </label>
            </div>
          )}
        </div>
      </div>
    </div>
  </DialogCard>
);

export default AddDevicePanel;

import React, { useState } from 'react';
import { Check, ChevronRight, MonitorSmartphone, Pencil, Unlink, X } from 'lucide-react';
import EmptyState from '../shared/EmptyState';
import { formatPercent, t } from '../../i18n';
import { BatteryIndicator } from '../BatteryIcon';
import { DeviceIcon } from '../DeviceIcon';
import type { PeerDevice } from '../../types/peer';
import type { DiscoveredDevice } from '../../types/link';
import { DEVICE_NAME_MAX } from '../../utils/deviceName';
import './connections.css';

interface PeerRowProps {
  deviceId: string;
  info: PeerDevice;
  /** The address discovery heard, shown while the device itself has none (offline). */
  discoveredAddress?: string;
  onOpen: (deviceId: string) => void;
  /** Called with the new name, already trimmed and changed. */
  onRename: (deviceId: string, name: string) => void;
  onPermissions: (deviceId: string) => void;
  onRemove: (deviceId: string, name: string) => void;
}

const SlidersIcon: React.FC = () => (
  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <line x1="4" y1="21" x2="4" y2="14" />
    <line x1="4" y1="10" x2="4" y2="3" />
    <line x1="12" y1="21" x2="12" y2="12" />
    <line x1="12" y1="8" x2="12" y2="3" />
    <line x1="20" y1="21" x2="20" y2="16" />
    <line x1="20" y1="12" x2="20" y2="3" />
    <line x1="1" y1="14" x2="7" y2="14" />
    <line x1="9" y1="8" x2="15" y2="8" />
    <line x1="17" y1="16" x2="23" y2="16" />
  </svg>
);

/** One paired device: its own rounded card that opens its control panel. The device icon sits in a tinted tile
 *  (blue, with a dot on its corner, while it is connected), the name leads, and the battery sits under it. */
const PeerRow: React.FC<PeerRowProps> = ({ deviceId, info, discoveredAddress, onOpen, onRename, onPermissions, onRemove }) => {
  const isActive = !!info.connected;
  const battery = info.battery;
  // A TV has no battery, so none is shown for one (other devices' batteries still show on a TV).
  const hasBattery = battery !== undefined && info.deviceType !== 'tv';
  const isRemote = !!(info.connected && info.link === 'remote');
  const address = info.ipAddress || discoveredAddress;
  // The line under the name says how it is, not where: the address means little to most people, so it is
  // only the hover title (and in the device panel). Through Tailscale it says so.
  const status = !isActive ? t('devices.offline') : isRemote ? t('devices.connectedRemote') : t('devices.connected');
  // The line under the name: the battery while connected (an offline level would be stale), otherwise the status.
  const showBattery = hasBattery && isActive;
  const batteryLabel = showBattery
    ? t(battery.isCharging ? 'devices.batteryCharging' : 'devices.battery', { level: formatPercent(Math.max(0, Math.min(100, Math.round(battery.currentCharge))) / 100) })
    : '';
  // The row's name says it all, in the order on screen: name, then status and battery.
  const spoken = batteryLabel ? `${status}, ${batteryLabel}` : status;
  const open = () => onOpen(deviceId);
  // While renaming, the name is a text box in place (Enter or Save keeps it, Escape or Cancel drops it).
  const [draft, setDraft] = useState<string | null>(null);
  const save = () => {
    const name = draft?.trim();
    if (name && name !== info.name) onRename(deviceId, name);
    setDraft(null);
  };

  if (draft !== null) {
    return (
      <div role="listitem">
        <div className={`peer-row conn-peer-row${isActive ? '' : ' conn-peer-offline'}`}>
          <div className="peer-info conn-peer-info conn-peer-editing">
            <span className="conn-peer-tile" aria-hidden="true">
              <DeviceIcon deviceType={info.deviceType} size={20} />
            </span>
            <input
              type="text"
              className="conn-rename-input"
              aria-label={t('devices.renameInput', { name: info.name })}
              value={draft}
              maxLength={DEVICE_NAME_MAX}
              autoFocus
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') save();
                if (e.key === 'Escape') {
                  // Only the rename is cancelled, not whatever is around the list.
                  e.stopPropagation();
                  setDraft(null);
                }
              }}
            />
          </div>
          <div className="conn-peer-actions">
            <button type="button" className="conn-perm-btn" onClick={save} aria-label={t('common.save')} title={t('common.save')}>
              <Check size={16} aria-hidden="true" />
            </button>
            <button type="button" className="conn-perm-btn" onClick={() => setDraft(null)} aria-label={t('common.cancel')} title={t('common.cancel')}>
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div role="listitem">
      {/* The panel shows its controls disabled while the device is offline. The name and status are one real
          button that opens it; its ::after covers the whole row, so a click anywhere on the row opens it too,
          while the Rename, Permissions and Remove buttons sit above it as siblings (never a button inside a button).
          Its name starts with the text it shows, so voice control finds it by what is on screen. */}
      <div className={`peer-row conn-peer-row${isActive ? '' : ' conn-peer-offline'}`}>
        <button
          type="button"
          className="peer-info conn-peer-info conn-peer-open"
          onClick={open}
          aria-label={t('devices.openPanel', { name: info.name, status: spoken })}
        >
          {/* The connection shows as a dot on the tile's corner (and the tile's tint), not as words: green, the
             accent when connected over the internet, red when offline. */}
          <span className="conn-peer-tile" aria-hidden="true" title={isActive ? undefined : address}>
            <DeviceIcon deviceType={info.deviceType} size={20} />
            <span className={`conn-peer-badge${!isActive ? ' conn-peer-badge--offline' : isRemote ? ' conn-peer-badge--remote' : ''}`} />
          </span>
          <div className="conn-peer-text">
            <strong className="conn-peer-name truncate" title={info.name}>{info.name}</strong>{' '}
            {isActive && (
              <span className="conn-peer-sub" title={address}>
                {showBattery && <BatteryIndicator level={battery.currentCharge} charging={battery.isCharging} />}
                {isRemote ? (
                  <span className="conn-peer-remote">{t('devices.remote')}</span>
                ) : (
                  !showBattery && <span className="truncate">{status}</span>
                )}
              </span>
            )}
          </div>
        </button>

        <div className="conn-peer-actions">
          <button
            type="button"
            className="conn-perm-btn"
            onClick={(e) => {
              e.stopPropagation();
              setDraft(info.name);
            }}
            title={t('devices.renameNamed', { name: info.name })}
            aria-label={t('devices.renameNamed', { name: info.name })}
          >
            <Pencil size={15} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="conn-perm-btn"
            onClick={(e) => {
              e.stopPropagation();
              onPermissions(deviceId);
            }}
            title={t('devices.permissionsFor', { name: info.name })}
            aria-label={t('devices.permissionsFor', { name: info.name })}
          >
            <SlidersIcon />
          </button>
          <button
            type="button"
            className="conn-danger-btn conn-remove-btn"
            onClick={(e) => {
              e.stopPropagation();
              onRemove(deviceId, info.name);
            }}
            aria-label={t('devices.removeNamed', { name: info.name })}
            title={t('devices.removeNamed', { name: info.name })}
          >
            <Unlink size={16} aria-hidden="true" />
          </button>
          <ChevronRight size={18} className="conn-peer-chevron" aria-hidden="true" />
        </div>
      </div>
    </div>
  );
};

interface PeerListProps {
  /** Paired devices, in display order. */
  peers: Array<[string, PeerDevice]>;
  discoveredPeers?: Map<string, DiscoveredDevice>;
  onOpen: (deviceId: string) => void;
  /** Called with the new name, already trimmed and changed. */
  onRename: (deviceId: string, name: string) => void;
  onPermissions: (deviceId: string) => void;
  onRemove: (deviceId: string, name: string) => void;
}

/** "Paired devices": a section label over one card per device, or an invitation to add one. */
const PeerList: React.FC<PeerListProps> = ({ peers, discoveredPeers, onOpen, onRename, onPermissions, onRemove }) => (
  <section className="conn-peers">
    <h2 className="section-label">{t('devices.trustedTitle')}</h2>
    <div id="peers" role={peers.length > 0 ? 'list' : undefined} aria-label={t('devices.trustedTitle')}>
      {peers.length === 0 ? (
        <div className="card">
          <EmptyState
            icon={MonitorSmartphone}
            title={t('devices.emptyTitle')}
            hint={t('devices.emptyHint')}
          />
        </div>
      ) : (
        peers.map(([deviceId, info]) => (
          <PeerRow
            key={deviceId}
            deviceId={deviceId}
            info={info}
            discoveredAddress={discoveredPeers?.get(deviceId)?.ipAddress}
            onOpen={onOpen}
            onRename={onRename}
            onPermissions={onPermissions}
            onRemove={onRemove}
          />
        ))
      )}
    </div>
  </section>
);

export default PeerList;

import React, { useState, useRef, useEffect, useId } from 'react';
import { t } from '../../i18n';
import './shared-cards.css';

interface LocalDeviceCardProps {
  deviceName: string;
  ipAddress?: string;
  ipAddresses?: string[];
  className?: string;
}

// The address the native side reports when there is no network; a placeholder, not display text.
const NO_IP = 'No IP Detected';
const LOOPBACK = '127.0.0.1';

/** This device's name and address in the title/top bar; a click lists all its addresses. */
const LocalDeviceCard: React.FC<LocalDeviceCardProps> = ({ deviceName, ipAddress, ipAddresses, className = '' }) => {
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const popoverId = useId();

  const isOnline = Boolean(ipAddress && ipAddress !== LOOPBACK && ipAddress !== NO_IP);
  const validIps =
    ipAddresses && ipAddresses.length > 0
      ? ipAddresses.filter((ip) => ip !== LOOPBACK)
      : isOnline && ipAddress
        ? [ipAddress]
        : [];

  const displayIp = validIps[0] ?? (isOnline && ipAddress ? ipAddress : t('devices.noIp'));
  const extraIpsCount = Math.max(0, validIps.length - 1);

  // Close on outside click or Escape
  useEffect(() => {
    if (!isOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsOpen(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen]);

  return (
    <div ref={containerRef} className={`local-device-card-wrapper shc-device-wrapper ${className}`}>
      <button
        type="button"
        className={`local-device-card shc-device-btn ${isOpen ? 'active-open' : ''}`}
        onClick={() => setIsOpen((prev) => !prev)}
        aria-expanded={isOpen}
        aria-controls={isOpen ? popoverId : undefined}
        aria-label={t('devices.thisDeviceLabel', {
          name: deviceName || t('common.loading'),
          status: isOnline ? t('devices.online') : t('devices.offline'),
          ip: extraIpsCount > 0 ? `${displayIp} ${t('devices.extraAddresses', { count: extraIpsCount })}` : displayIp,
        })}
      >
        <span className={`status-dot shc-device-dot ${isOnline ? '' : 'status-offline'}`} aria-hidden="true" />
        <span className="device-details shc-device-details">
          <span id="header-device-name" title={deviceName}>{deviceName || t('common.loading')}</span>{' '}
          <span id="header-device-ip">
            {displayIp}
            {extraIpsCount > 0 && (
              <>
                {' '}
                <span className="shc-device-extra">{t('devices.extraAddresses', { count: extraIpsCount })}</span>
              </>
            )}
          </span>
        </span>
      </button>

      {isOpen && (
        <div id={popoverId} className="device-ip-popover shc-device-popover">
          <div className="device-ip-popover-list" role="list" aria-label={t('devices.addresses')}>
            {validIps.length > 0 ? (
              validIps.map((ip) => (
                <div key={ip} className="device-ip-popover-item" role="listitem">
                  <span className="popover-ip-text">{ip}</span>
                </div>
              ))
            ) : (
              <div className="device-ip-popover-empty">{t('devices.noNetwork')}</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default LocalDeviceCard;

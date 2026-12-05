import React from 'react';
import Logo from './shared/Logo';
import LocalDeviceCard from './shared/LocalDeviceCard';
import { RotateCw } from 'lucide-react';
import { IS_ANDROID, IS_TV } from '../utils/platform';
import { t } from '../i18n';
import './chrome/chrome.css';

interface TopBarProps {
  deviceName?: string;
  ipAddress?: string;
  ipAddresses?: string[];
  isMobile?: boolean;
  isSidebarCollapsed?: boolean;
  onToggleSidebar?: () => void;
}

const TopBar: React.FC<TopBarProps> = ({
  deviceName = '',
  ipAddress,
  ipAddresses,
  isMobile = IS_ANDROID,
  isSidebarCollapsed = false,
  onToggleSidebar,
}) => {
  return (
    <header className="top-bar">
      {/* Left: Sidebar Toggle + Brand Logo */}
      <div className="brand-group chr-brand-group">
        {onToggleSidebar && !isMobile && (
          <div className="sidebar-toggle-wrapper">
            <button
              type="button"
              onClick={onToggleSidebar}
              title={isSidebarCollapsed ? t('devices.expandSidebar') : t('devices.collapseSidebar')}
              aria-label={isSidebarCollapsed ? t('devices.expandSidebar') : t('devices.collapseSidebar')}
              aria-expanded={!isSidebarCollapsed}
              className="sidebar-toggle-btn"
            >
              <svg
                width="19"
                height="19"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                {isSidebarCollapsed ? (
                  <>
                    <rect width="18" height="18" x="3" y="3" rx="2" />
                    <path d="M9 3v18" />
                    <path d="m14 9 3 3-3 3" />
                  </>
                ) : (
                  <>
                    <rect width="18" height="18" x="3" y="3" rx="2" />
                    <path d="M9 3v18" />
                    <path d="m16 15-3-3 3-3" />
                  </>
                )}
              </svg>
            </button>
          </div>
        )}

        <div className="brand chr-brand">
          <Logo size={17} showText={true} />
        </div>

        {/* A TV has no touch, so no pull-to-refresh: reloading is a button the remote can reach,
            placed beside the logo like the desktop title bar. */}
        {IS_TV && (
          <button
            type="button"
            className="tv-reload-btn"
            aria-label={t('common.reload')}
            title={t('common.reload')}
            onClick={() => window.location.reload()}
          >
            <RotateCw size={20} aria-hidden="true" />
          </button>
        )}
      </div>

      {/* Center Spacer */}
      <div className="chr-topbar-spacer" />

      {/* Local device identity on Right */}
      <div className="topbar-device-card chr-topbar-device">
        <LocalDeviceCard
          deviceName={deviceName}
          ipAddress={ipAddress}
          ipAddresses={ipAddresses}
        />
      </div>
    </header>
  );
};

export default TopBar;

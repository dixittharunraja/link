import React from 'react';
import { t } from '../../i18n';
import type { DeviceApp } from '../../hooks/useDeviceApps';
import '../../i18n/en/tools';

/** An app's icon from the device, or its first letter on an accent tile when the device sent none. */
const AppIcon: React.FC<{ app: DeviceApp; large?: boolean }> = ({ app, large = false }) => {
  const size = large ? 40 : 22;
  const sizeClass = large ? 'ov-app-icon ov-app-icon--lg' : 'ov-app-icon';
  return app.icon ? (
    <img src={`data:image/png;base64,${app.icon}`} alt="" width={size} height={size} className={sizeClass} />
  ) : (
    <div className={`${sizeClass} ov-app-icon--letter`} aria-hidden="true">{app.label.charAt(0).toUpperCase()}</div>
  );
};

interface FavouriteAppsProps {
  pinned: DeviceApp[];
  onLaunch: (pkg: string) => void;
}

/** The pinned apps, kept on the remote's main screens for one-tap launching. Nothing when none are pinned. */
export const FavouriteApps: React.FC<FavouriteAppsProps> = ({ pinned, onLaunch }) => {
  if (pinned.length === 0) return null;
  return (
    <div className="ov-favs">
      <div className="ov-favs-title">{t('tools.kbd.favourites')}</div>
      <div className="ov-favs-row">
        {pinned.map((app) => (
          <button
            key={app.package}
            type="button"
            className="ov-fav"
            onClick={() => onLaunch(app.package)}
            title={t('tools.kbd.openApp', { name: app.label })}
            aria-label={t('tools.kbd.openApp', { name: app.label })}
          >
            <AppIcon app={app} />
            <span className="ov-fav-label">{app.label}</span>
          </button>
        ))}
      </div>
    </div>
  );
};

interface AppsPanelProps {
  apps: DeviceApp[];
  loading: boolean;
  onRefresh: () => void;
  isPinned: (pkg: string) => boolean;
  onTogglePin: (app: DeviceApp) => void;
  onLaunch: (pkg: string) => void;
}

/** Everything the target can launch. Tap to open; the star adds it to the D-pad's favourites. */
export const AppsPanel: React.FC<AppsPanelProps> = ({ apps, loading, onRefresh, isPinned, onTogglePin, onLaunch }) => (
  <div className="ov-apps">
    <div className="ov-apps-bar">
      <span role="status">
        {loading && apps.length === 0 ? t('tools.kbd.loadingApps') : t('tools.kbd.appsCount', { count: apps.length })}
      </span>
      <button type="button" className="ov-action ov-action--small" onClick={onRefresh}>{t('tools.kbd.refresh')}</button>
    </div>
    {apps.length === 0 && !loading && <div className="ov-apps-empty">{t('tools.kbd.noApps')}</div>}
    <div className="ov-apps-grid">
      {apps.map((app) => {
        const pinned = isPinned(app.package);
        return (
          <div key={app.package} className="ov-app-cell">
            <button
              type="button"
              className="ov-app"
              onClick={() => onLaunch(app.package)}
              title={t('tools.kbd.openApp', { name: app.label })}
              aria-label={t('tools.kbd.openApp', { name: app.label })}
            >
              <AppIcon app={app} large />
              <span className="ov-app-label">{app.label}</span>
            </button>
            <button
              type="button"
              className={pinned ? 'ov-pin ov-pin--on' : 'ov-pin'}
              onClick={() => onTogglePin(app)}
              title={pinned ? t('tools.kbd.unpinHint') : t('tools.kbd.pinHint')}
              aria-label={pinned ? t('tools.kbd.unpinApp', { name: app.label }) : t('tools.kbd.pinApp', { name: app.label })}
              aria-pressed={pinned}
            >
              <span aria-hidden="true">{pinned ? '★' : '☆'}</span>
            </button>
          </div>
        );
      })}
    </div>
  </div>
);

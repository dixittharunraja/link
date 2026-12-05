import React, { useState, useEffect } from 'react';
import { ChevronLeft, ChevronRight, RotateCw, Minus, Square, Copy, X } from 'lucide-react';
import Logo from './shared/Logo';
import LocalDeviceCard from './shared/LocalDeviceCard';
import { IS_ANDROID } from '../utils/platform';
import { t } from '../i18n';
import './chrome/chrome.css';

// The window API is about 100 kB and only the desktop title bar needs it, so it loads after first paint
// instead of sitting in the main bundle the phone and TV also download.
const currentWindow = () => import('@tauri-apps/api/window').then((m) => m.getCurrentWindow());

interface DesktopTitleBarProps {
  isMobile?: boolean;
  deviceName?: string;
  ipAddress?: string;
  ipAddresses?: string[];
}

const DesktopTitleBar: React.FC<DesktopTitleBarProps> = ({
  isMobile = IS_ANDROID,
  deviceName = '',
  ipAddress,
  ipAddresses,
}) => {
  const [mounted, setMounted] = useState(false);
  const [isMaximized, setIsMaximized] = useState(false);

  useEffect(() => {
    setMounted(true);
    if (isMobile) return undefined;
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    currentWindow()
      .then(async (appWindow) => {
        if (cancelled) return;
        appWindow.isMaximized().then(setIsMaximized).catch(() => {});
        const off = await appWindow.onResized(async () => {
          try {
            setIsMaximized(await appWindow.isMaximized());
          } catch {
            // the window is closing
          }
        });
        if (cancelled) off();
        else unlisten = off;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [isMobile]);

  if (!mounted || isMobile) return null;

  const handleBack = () => {
    if (typeof window !== 'undefined') window.history.back();
  };

  const handleForward = () => {
    if (typeof window !== 'undefined') window.history.forward();
  };

  const handleReload = () => {
    if (typeof window !== 'undefined') window.location.reload();
  };

  const handleMinimize = () => {
    currentWindow().then((w) => w.minimize()).catch((e: unknown) => {
      console.error('Failed to minimize window:', e);
    });
  };

  const handleToggleMaximize = async () => {
    try {
      const appWindow = await currentWindow();
      const max = await appWindow.isMaximized();
      if (max) {
        await appWindow.unmaximize();
        setIsMaximized(false);
      } else {
        await appWindow.maximize();
        setIsMaximized(true);
      }
    } catch (e) {
      console.error('Failed to toggle maximize window:', e);
    }
  };

  const handleClose = () => {
    currentWindow().then((w) => w.close()).catch((e: unknown) => {
      console.error('Failed to close window:', e);
    });
  };

  return (
    <header
      data-tauri-drag-region
      onDoubleClick={handleToggleMaximize}
      className="desktop-titlebar chr-titlebar"
    >
      {/* Left: Favicon Logo + Link Name + History Navigation Controls */}
      <div className="titlebar-left-group" data-tauri-drag-region="false">
        <div className="titlebar-brand" title={t('common.appName')}>
          <Logo size={15} showText={true} />
        </div>

        <div className="titlebar-nav-controls" role="group" aria-label={t('nav.history')}>
          <button
            type="button"
            onClick={handleBack}
            title={t('common.back')}
            aria-label={t('common.back')}
            className="titlebar-btn"
          >
            <ChevronLeft size={16} />
          </button>
          <button
            type="button"
            onClick={handleForward}
            title={t('common.forward')}
            aria-label={t('common.forward')}
            className="titlebar-btn"
          >
            <ChevronRight size={16} />
          </button>
          <button
            type="button"
            onClick={handleReload}
            title={t('common.reload')}
            aria-label={t('common.reload')}
            className="titlebar-btn"
          >
            <RotateCw size={13} />
          </button>
        </div>
      </div>

      {/* Middle: Draggable Empty Title Region */}
      <div data-tauri-drag-region className="chr-titlebar-spacer" />

      {/* Right: Device Identity Status Card + Window Controls */}
      <div className="titlebar-right-group" data-tauri-drag-region="false">
        <div className="titlebar-device-card">
          <LocalDeviceCard
            deviceName={deviceName}
            ipAddress={ipAddress}
            ipAddresses={ipAddresses}
          />
        </div>

        <div className="titlebar-window-controls" role="group" aria-label={t('nav.windowControls')}>
          <button
            type="button"
            onClick={handleMinimize}
            title={t('common.minimize')}
            aria-label={t('common.minimize')}
            className="titlebar-win-btn"
          >
            <Minus size={14} />
          </button>
          <button
            type="button"
            onClick={handleToggleMaximize}
            title={isMaximized ? t('common.restore') : t('common.maximize')}
            aria-label={isMaximized ? t('common.restore') : t('common.maximize')}
            className="titlebar-win-btn"
          >
            {isMaximized ? <Copy size={12} /> : <Square size={12} />}
          </button>
          <button
            type="button"
            onClick={handleClose}
            title={t('common.close')}
            aria-label={t('common.close')}
            className="titlebar-win-btn titlebar-win-close"
          >
            <X size={14} />
          </button>
        </div>
      </div>
    </header>
  );
};

export default DesktopTitleBar;

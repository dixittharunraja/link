import { useCallback, useEffect, useRef, useState } from 'react';
import { IS_TV } from '../utils/platform';

const VALID_TABS = ['devices', 'files', 'tools', 'notifications', 'commands', 'settings'];

const getInitialTab = (): string => {
  try {
    const hash = window.location.hash.replace(/^#\/?/, '');
    if (VALID_TABS.includes(hash)) return hash;
    const stored = sessionStorage.getItem('link_active_tab');
    if (stored && VALID_TABS.includes(stored)) return stored;
  } catch {}
  return 'devices';
};

/**
 * The active tab, restored on reload from the URL hash or sessionStorage and kept in step with browser
 * back/forward. Opening Settings re-checks the phone's permissions (`updatePermissionsUI`).
 */
export function useTabNavigation(updatePermissionsUI: () => void) {
  const [activeTab, setActiveTab] = useState<string>(getInitialTab);

  const handleSetActiveTab = useCallback((tab: string, pushHistory = true) => {
    if (!VALID_TABS.includes(tab)) return;
    setActiveTab(tab);
    try {
      sessionStorage.setItem('link_active_tab', tab);
      if (pushHistory && !IS_TV && window.location.hash.replace(/^#\/?/, '') !== tab) {
        window.history.pushState({ tab }, '', `#${tab}`);
      }
    } catch {}
    if (tab === 'settings') {
      updatePermissionsUI();
    }
  }, [updatePermissionsUI]);

  // Keeps browser back/forward and reloads in sync with activeTab. Only the tab restored at startup is written
  // into the URL here; later switches push their own history entries (handleSetActiveTab).
  const initialTabRef = useRef(activeTab);
  useEffect(() => {
    const handlePopState = () => {
      const hash = window.location.hash.replace(/^#\/?/, '');
      if (VALID_TABS.includes(hash)) {
        setActiveTab(hash);
        try {
          sessionStorage.setItem('link_active_tab', hash);
        } catch {}
        if (hash === 'settings') {
          updatePermissionsUI();
        }
      }
    };

    window.addEventListener('popstate', handlePopState);
    window.addEventListener('hashchange', handlePopState);

    const currentHash = window.location.hash.replace(/^#\/?/, '');
    const initialTab = initialTabRef.current;
    if (currentHash !== initialTab) {
      window.history.replaceState({ tab: initialTab }, '', `#${initialTab}`);
    }

    return () => {
      window.removeEventListener('popstate', handlePopState);
      window.removeEventListener('hashchange', handlePopState);
    };
  }, [updatePermissionsUI]);

  return { activeTab, handleSetActiveTab };
}

import React from 'react';
import { MonitorSmartphone, FolderTree, Wrench, Bell, Terminal, Settings2 } from 'lucide-react';
import { t, type MessageKey } from '../i18n';

interface SidebarProps {
  activeTab: string;
  setActiveTab: (tab: string) => void;
  isMobile?: boolean;
}

const NAV_ITEMS: { id: string; label: MessageKey; icon: typeof MonitorSmartphone }[] = [
  { id: 'devices', label: 'nav.devices', icon: MonitorSmartphone },
  { id: 'files', label: 'nav.files', icon: FolderTree },
  { id: 'tools', label: 'nav.tools', icon: Wrench },
  { id: 'notifications', label: 'nav.notifications', icon: Bell },
  { id: 'commands', label: 'nav.commands', icon: Terminal },
  { id: 'settings', label: 'nav.settings', icon: Settings2 },
];

/** The main menu: a side column on desktop, a bottom tab bar on a phone, an icon rail in narrow windows.
 *  Items are real buttons (so Tab, Enter and Space work and tvNav's D-pad reaches them by .nav-item). */
const Sidebar: React.FC<SidebarProps> = ({ activeTab, setActiveTab, isMobile }) => {
  // Shell commands run on a PC, so the phone has no page for them.
  const items = isMobile ? NAV_ITEMS.filter((item) => item.id !== 'commands') : NAV_ITEMS;

  return (
    <nav className="sidebar" aria-label={t('nav.menu')}>
      <div className="nav-list">
        {items.map((item) => {
          const Icon = item.icon;
          const isActive = activeTab === item.id;
          const label = t(item.label);
          return (
            <button
              key={item.id}
              type="button"
              className={`nav-item ${isActive ? 'active' : ''}`}
              onClick={() => setActiveTab(item.id)}
              aria-label={label}
              title={label}
              aria-current={isActive ? 'page' : undefined}
            >
              <span className="nav-icon-wrapper" aria-hidden="true">
                <Icon className="nav-icon" size={19} />
              </span>
              <span className="nav-label">{label}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
};

export default Sidebar;

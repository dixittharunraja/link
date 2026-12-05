import React, { useState } from 'react';
import { permissionReason } from '../../utils/permission-reasons';
import { errorMessage } from '../../utils/errors';
import { toast } from '../../utils/toast';
import { t, type MessageKey } from '../../i18n';
import { link } from '../../bridge/link';
import '../../i18n/en/settings';
import './settings.css';

// Names for the Android permission keys that do not read well split from camelCase.
const PERMISSION_NAMES: Record<string, MessageKey> = {
  dnd: 'settings.perm.dnd',
  batteryOpt: 'settings.perm.batteryOpt',
  notificationAccess: 'settings.perm.notificationAccess',
  overlay: 'settings.perm.overlay',
};

function permissionName(permKey: string): string {
  const named = PERMISSION_NAMES[permKey];
  return named ? t(named) : permKey.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase());
}

/** One Android permission: its name, what it is for, a switch, and the full reason on request. */
export const PermissionRow: React.FC<{ permKey: string; granted: boolean; onRequest?: (key: string) => void }> = ({
  permKey,
  granted,
  onRequest,
}) => {
  const [expanded, setExpanded] = useState(false);
  const name = permissionName(permKey);
  const reason = permissionReason(permKey);
  const onToggle = () => {
    // Android cannot revoke a permission for an app; turning one off goes to its settings page.
    if (!granted && onRequest) {
      onRequest(permKey);
      return;
    }
    link.openAppSettings().catch((err: unknown) => {
      toast.error(t('settings.appSettingsFailed', { reason: errorMessage(err) }));
    });
  };
  return (
    <div>
      <div className="set-perm-head">
        <div className="set-row-text">
          <div className="set-row-title">{name}</div>
          {reason && (
            <button type="button" className="set-perm-why" onClick={() => setExpanded(!expanded)} aria-expanded={expanded}>
              {reason.title} · <span className="set-perm-why-toggle">{expanded ? t('settings.less') : t('settings.why')}</span>
            </button>
          )}
        </div>
        <label className="switch-container set-switch">
          <span className="switch">
            <input type="checkbox" role="switch" aria-checked={granted} checked={granted} aria-label={name} onChange={onToggle} />
            <span className="slider" aria-hidden="true"></span>
          </span>
        </label>
      </div>
      {expanded && reason && <div className="set-perm-reason">{reason.reason}</div>}
    </div>
  );
};

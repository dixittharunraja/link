import React, { useEffect, useState } from 'react';
import { errorMessage } from '../../utils/errors';
import { toast } from '../../utils/toast';
import ToggleRow from '../ToggleRow';
import { t } from '../../i18n';
import '../../i18n/en/settings';
import { SettingRow } from './SettingRow';
import { link } from '../../bridge/link';
import './settings.css';

type InternetState = { enabled: boolean; server: string; defaultServer: string };

/**
 * "Connect over the internet": paired devices reach each other directly away from home, introduced by a
 * rendezvous service. Link's own is built in; anyone can run theirs (cloud/rendezvous) and enter it here.
 */
export const InternetRows: React.FC = () => {
  const [state, setState] = useState<InternetState | null>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');

  useEffect(() => {
    link.getInternetConnect().then(setState).catch(() => {});
  }, []);

  if (!state) return null;

  const toggle = (on: boolean) => {
    setState({ ...state, enabled: on });
    link.setInternetConnect(on).catch((err: unknown) => {
      setState((s) => (s ? { ...s, enabled: !on } : s));
      toast.error(t('settings.saveFailed', { reason: errorMessage(err) }));
    });
  };

  const save = () => {
    const server = draft.trim();
    link
      .setInternetServer(server)
      .then(() => {
        setState({ ...state, server });
        setEditing(false);
      })
      .catch((err: unknown) => toast.error(t('settings.saveFailed', { reason: errorMessage(err) })));
  };

  const inUse = state.server || state.defaultServer;
  const serverRow = editing ? (
    <div className="set-rename">
      <input
        type="url"
        className="set-rename-input"
        aria-label={t('settings.internetServer')}
        placeholder={state.defaultServer || 'wss://'}
        autoFocus
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') save();
          else if (e.key === 'Escape') setEditing(false);
        }}
        maxLength={256}
      />
      <div className="set-rename-actions">
        <button type="button" className="set-rename-btn" onClick={save}>
          {t('common.save')}
        </button>
        <button type="button" className="set-rename-btn set-rename-cancel" onClick={() => setEditing(false)}>
          {t('common.cancel')}
        </button>
      </div>
    </div>
  ) : (
    <SettingRow
      title={t('settings.internetServer')}
      description={inUse ? (state.server ? state.server : t('settings.internetServerDefault')) : t('settings.internetServerNone')}
    >
      <button
        type="button"
        className="set-rename-btn"
        onClick={() => {
          setDraft(state.server);
          setEditing(true);
        }}
        aria-label={t('settings.internetServerChange')}
      >
        {t('settings.change')}
      </button>
    </SettingRow>
  );

  return (
    <>
      <ToggleRow title={t('settings.internet')} description={t('settings.internetHint')} checked={state.enabled} onChange={toggle} />
      {state.enabled && serverRow}
    </>
  );
};

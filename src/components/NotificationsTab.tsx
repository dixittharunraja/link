import React, { useState } from 'react';
import { BellOff } from 'lucide-react';
import EmptyState from './shared/EmptyState';
import { t } from '../i18n';
import '../i18n/en/notifications';
import { toast } from '../utils/toast';
import { errorMessage } from '../utils/errors';
import './tabs/notifications.css';

interface NotificationItem {
  key: string;
  deviceId: string;
  body: {
    id: string;
    appName: string;
    title?: string;
    text?: string;
    ticker?: string;
    requestReplyId?: string;
  };
}

interface NotificationsTabProps {
  notifications: NotificationItem[];
  peers?: Map<string, { name?: string }>;
  onReply: (deviceId: string, replyId: string, message: string, notifKey: string) => Promise<void>;
}

const NotificationsTab: React.FC<NotificationsTabProps> = ({
  notifications,
  peers,
  onReply,
}) => {
  const [replies, setReplies] = useState<Record<string, string>>({});

  const handleSendReply = (item: NotificationItem) => {
    const text = replies[item.key]?.trim();
    if (!text || !item.body.requestReplyId) return;
    onReply(item.deviceId, item.body.requestReplyId, text, item.key).then(
      () => {
        setReplies((prev) => {
          const copy = { ...prev };
          delete copy[item.key];
          return copy;
        });
      },
      (err: unknown) => toast.error(t('notifications.replyFailed', { reason: errorMessage(err) })),
    );
  };

  const handleKeyPress = (e: React.KeyboardEvent, item: NotificationItem) => {
    if (e.key === 'Enter') {
      handleSendReply(item);
    }
  };

  const getDeviceDisplayName = (deviceId: string) => {
    return peers?.get(deviceId)?.name || deviceId.slice(0, 8);
  };

  return (
    <div id="tab-notifications" className="tab-content active tab-notif">
      <div className="card">
        <h2 className="card-title">{t('notifications.cardTitle')}</h2>
        {notifications.length === 0 ? (
          <EmptyState icon={BellOff} title={t('notifications.emptyTitle')} hint={t('notifications.emptyHint')} />
        ) : (
          <div id="notifications-list" role="list" aria-label={t('notifications.listLabel')}>
            {notifications.map((item) => {
              const body = item.body;
              const titleText = body.title ? body.title : body.appName;
              const deviceName = getDeviceDisplayName(item.deviceId);
              const source = deviceName
                ? t('notifications.source', { device: deviceName, app: body.appName })
                : body.appName;
              const hasReply = !!body.requestReplyId;

              return (
                <div key={item.key} role="listitem" className="notif-card tab-notif-item">
                  {body.title && (
                    <div className="truncate tab-notif-source" title={source}>
                      {source}
                    </div>
                  )}
                  <div className="tab-notif-title">{titleText}</div>
                  {body.text && <div className="tab-notif-text">{body.text}</div>}

                  {hasReply && (
                    <div className="flex-row tab-notif-reply">
                      <input
                        type="text"
                        className="tab-notif-input"
                        placeholder={t('notifications.replyPlaceholder')}
                        aria-label={t('notifications.replyLabel', { app: body.appName })}
                        value={replies[item.key] || ''}
                        onChange={(e) => setReplies((prev) => ({ ...prev, [item.key]: e.target.value }))}
                        onKeyDown={(e) => handleKeyPress(e, item)}
                      />
                      <button
                        type="button"
                        className="tab-notif-send"
                        onClick={() => handleSendReply(item)}
                        aria-label={t('notifications.sendReplyTo', { app: body.appName })}
                      >
                        {t('notifications.send')}
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};

export default NotificationsTab;

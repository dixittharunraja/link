import { useEffect, useState } from 'react';
import { errorMessage } from '../utils/errors';
import { collectSubscriptions } from '../utils/subscriptions';
import type { NotificationBody } from '../types/link';
import { link as linkApi } from '../bridge/link';


// Notifications are keyed and de-duplicated, but only a matching cancel packet removes one.
const MAX_NOTIFICATIONS = 200;

interface NotificationItem {
  key: string;
  deviceId: string;
  body: NotificationBody;
}

/** Notifications mirrored from paired phones. */
export function useNotifications(addLog: (msg: string) => void) {
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);

  useEffect(() => {
    const [events, unsubscribeAll] = collectSubscriptions(linkApi);

    events.onNotificationReceived((deviceId: string, body) => {
      setNotifications((prev) => {
        const key = `${deviceId}|${body.id}`;
        const filtered = prev.filter((n) => n.key !== key);
        // Capped: entries are removed only by a matching cancel packet, which often never arrives
        // (phone rebooted, listener service restarted, mesh-sync duplicate).
        return [{ key, deviceId, body }, ...filtered].slice(0, MAX_NOTIFICATIONS);
      });
    });

    events.onNotificationCancelled((deviceId: string, id: string) => {
      setNotifications((prev) => {
        const key = `${deviceId}|${id}`;
        return prev.filter((n) => n.key !== key);
      });
    });

    return unsubscribeAll;
  }, []);

  const handleReplyNotification = async (deviceId: string, replyId: string, message: string, notifKey: string) => {
    addLog(`Replying to notification: "${message}"`);
    try {
      await linkApi.sendNotificationReply(deviceId, replyId, message);
      addLog('Reply sent successfully!');
      setNotifications((prev) => prev.filter((n) => n.key !== notifKey));
    } catch (err) {
      addLog(`Failed to reply to notification: ${errorMessage(err)}`);
      // The tab keeps the typed reply and tells the user (NotificationsTab).
      throw err;
    }
  };

  return { notifications, handleReplyNotification };
}

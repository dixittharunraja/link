import type { Catalog } from '.';
import { registerMessages } from '../messages';

// Strings for the notifications tab.
export const notifications = {
  'notifications.cardTitle': 'Notifications from your devices',
  'notifications.emptyTitle': 'No notifications yet',
  'notifications.emptyHint':
    'Notifications from paired phones appear here. Turn on notification sync for a phone in its settings (the gear icon on the Connections page).',
  'notifications.replyPlaceholder': 'Type a reply…',
  'notifications.replyLabel': 'Reply to {app}',
  'notifications.send': 'Send',
  'notifications.sendReplyTo': 'Send reply to {app}',
  'notifications.replyFailed': 'Could not send the reply: {reason}',
  'notifications.listLabel': 'Notifications',
  'notifications.source': '{device} • {app}',
} satisfies Catalog;

registerMessages(notifications);

import type { Catalog } from '.';
import { registerMessages } from '../messages';

// Walkie-talkie (WalkieTalkieTab and its parts). Loaded with that code, so these strings stay out of the startup bundle.
export const walkie = {
  'walkie.youLabel': '(You)',
  'walkie.noSessionOn': 'No active session found on {name}',
  'walkie.micDenied': 'Microphone access denied: {message}',
  'walkie.hostFull': 'The session is full',
  'walkie.sessionFull': 'That session is full',
  'walkie.sessionGone': 'That session is no longer available',
  'walkie.connectionLost': 'Connection lost',
  'walkie.guestName': 'Guest ({address})',
  'walkie.admitFailed': 'Failed to admit guest',
  'walkie.acceptFailed': 'Failed to accept {name}',
  'walkie.joinFailed': 'Failed to join session',
  'walkie.unreachable': 'Could not reach {name}',
  'walkie.connectFailed': 'Could not connect: {message}',
  'walkie.guestListenerFailed': 'Devices cannot join by address: {message}',
  'walkie.actionFailed': 'That did not work: {message}',
  'walkie.closeFailed': 'The session did not close cleanly: {message}',
} satisfies Catalog;

registerMessages(walkie);

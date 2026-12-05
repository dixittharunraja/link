import type { Catalog } from '.';
import { registerMessages } from '../messages';

// Remote screen viewer and remote-control guest (RemoteControlViewer, RemoteControlGuestTab, InputGuestParts). Loaded with that code, so these strings stay out of the startup bundle.
export const remote = {
  'remote.view.connecting': 'Connecting Stream...',
  'remote.view.disconnected': 'Disconnected',
  'remote.view.exitHint': 'Swipe back again to end the session',
  'remote.view.noSecondScreen': 'Could not extend onto this PC: no second screen is available. Reinstall Link on the PC to add the virtual display, or plug in a monitor, then try again.',
  'remote.view.denied': 'Screen capture permission was denied on the host.',
  'remote.view.kicked': 'Removed by host',
  'remote.view.hostEnded': 'Host ended the session.',
  'remote.view.noResponse': 'The device did not respond. Open Link on it and try again.',
  'remote.addressUnknown': 'unknown',
  'remote.rc.hostQrAlt': 'Remote Control Host QR',
  'remote.rc.joinName': 'Remote Control',
  'remote.rc.unnamedGuest': 'Remote device',
  'remote.ext.hostQrAlt': 'Extend Screen Host QR',
  'remote.ext.joinName': 'Extended Screen',
  'remote.ext.unsupportedTarget': 'Only a computer can be extended, not a phone.',
} satisfies Catalog;

registerMessages(remote);

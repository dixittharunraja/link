import type { Catalog } from '.';

// Navigation: tab names (also the page titles) and the main menu.
export const nav = {
  'nav.devices': 'Connections',
  'nav.files': 'File Explorer',
  'nav.tools': 'Tools',
  'nav.notifications': 'Notifications',
  'nav.commands': 'Shell Commands',
  'nav.settings': 'Settings',
  'nav.menu': 'Main menu',
  'nav.windowControls': 'Window controls',
  'nav.history': 'History',
  'nav.filesDevice': 'Device to browse',
  'nav.pairRequest.title': 'Add to Trusted Pool',
  'nav.pairRequest.subtitle': 'wants to join your trusted pool',
  'nav.pairRequest.accept': 'Accept',
  // Comparing the code is the whole check, so the buttons ask for it rather than a plain Accept.
  'nav.pairRequest.codesMatch': 'Codes match, pair',
  'nav.pairRequest.codesDiffer': 'They don’t match',
  'nav.pairRequest.compareHint': 'Check that {name} shows the same code',
  'nav.pairRequest.mismatchWarning': 'Pairing cancelled. Different codes mean something on this network may be trying to sit between the two devices. Try again, ideally with the QR code.',
  'nav.pairRequest.pair': 'Pair',
  'nav.pairRequest.scanned': '{name} ({type}) scanned the QR code on your screen. Pair only if this is your device.',
  'nav.pairRequest.typePhone': 'phone',
  'nav.pairRequest.typeTv': 'TV',
  'nav.pairRequest.typePc': 'PC',
  'nav.pairRequest.typeUnknown': 'unknown device',
  'nav.pairRequest.acceptFailed': 'Could not accept the pair request: {reason}',
  'nav.pairRequest.rejectFailed': 'Could not turn down the pair request: {reason}',
} satisfies Catalog;

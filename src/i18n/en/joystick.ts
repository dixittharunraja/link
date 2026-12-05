import type { Catalog } from '.';
import { registerMessages } from '../messages';

// Game controller overlay and tab (JoystickOverlay, JoystickTab). Loaded with that code, so these strings stay out of the startup bundle.
export const joystick = {
  // Names given to new custom layouts.
  'joystick.preset.custom': 'Custom',
  'joystick.preset.copyOf': '{name} copy',
  'joystick.preset.numbered': '{name} {n}',
  // Controller button caps, as printed on the pads Link emulates.
  'joystick.cap.ls': 'LS',
  'joystick.cap.rs': 'RS',
  'joystick.cap.lt': 'LT',
  'joystick.cap.rt': 'RT',
  'joystick.cap.lb': 'LB',
  'joystick.cap.rb': 'RB',
  'joystick.cap.select': 'SELECT',
  'joystick.cap.start': 'START',
  'joystick.cap.steer': 'STEER',
  'joystick.editHint': 'Drag to move · drag ⤢ to resize (LB/RB/LT/RT stretch freely)',
  'joystick.mode.tap': 'Tap',
  'joystick.mode.pull': 'Pull',
  'joystick.mode.push': 'Push',
  'joystick.mode.stick': 'Stick',
  'joystick.mode.steer': 'Steer',
  'joystick.feel': '{control} feel',
  'joystick.dpad': 'D-pad',
  'joystick.layoutClassic': 'Classic',
  'joystick.layoutDriving': 'Driving',
  'joystick.defaultPlayerName': 'Player',
  'joystick.err.slotsFull': 'That host already has 4 controllers connected.',
  'joystick.err.driverMissing': "That host doesn't have the Joystick driver installed.",
  'joystick.err.connectFailed': 'Failed to connect — try again.',
  'joystick.err.hello': 'Could not reach the host: {reason}',
  'joystick.err.openDriverPage': 'Could not open the download page ({reason}). Visit {url} in a browser.',
  'joystick.err.kick': 'Could not disconnect the controller: {reason}',
  'joystick.err.block': 'Could not block the controller: {reason}',
  'joystick.err.guest': 'Could not answer the controller request: {reason}',
  'joystick.err.shizuku': 'Could not ask Shizuku for permission: {reason}',
} satisfies Catalog;

registerMessages(joystick);

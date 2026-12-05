import { useState } from 'react';
import type React from 'react';
import { sendOrReport, sendQuietly } from './sendInput';
import { keepKeyForTarget } from './useOverlayDialog';
import { link } from '../../bridge/link';

// Ctrl shortcuts are sent as special keys, which the target performs as accessibility
// select-all/copy/paste/cut actions.
const SHORTCUTS: Record<string, string> = { a: 'SELECT_ALL', c: 'COPY', v: 'PASTE', x: 'CUT' };
const KEYS: Record<string, string> = {
  ArrowUp: 'DPAD_UP',
  ArrowDown: 'DPAD_DOWN',
  ArrowLeft: 'DPAD_LEFT',
  ArrowRight: 'DPAD_RIGHT',
  Enter: 'ENTER',
  Escape: 'BACK',
  Tab: 'TAB',
};
// Keys that the overlay itself would otherwise act on (Escape closes it, Tab moves focus). From the typing
// field they are the target's, so they stop here.
const TARGET_ONLY = new Set(['Escape', 'Tab']);

// The typing field always holds one space, so a Backspace on the phone's soft keyboard (which sends no
// key event there) still shows up as the value getting shorter.
const FIELD_SEED = ' ';

/**
 * Keys and text for the TV remote. `sendKey` is for buttons (a failure is shown); the typing field's
 * handlers forward what is typed on this device's keyboard as it happens.
 */
export function useTvRemoteKeys(deviceId: string) {
  const linkApi = link;
  const [typedText, setTypedText] = useState(FIELD_SEED);

  const sendKey = (specialKey: string) => sendOrReport(linkApi.sendRemoteInput(deviceId, undefined, specialKey));
  const sendText = (text: string) => {
    if (text) sendOrReport(linkApi.sendRemoteInput(deviceId, text, undefined));
  };
  const forwardKey = (specialKey: string) => sendQuietly(linkApi.sendRemoteInput(deviceId, undefined, specialKey));

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    const shortcut = e.ctrlKey || e.metaKey ? SHORTCUTS[e.key.toLowerCase()] : undefined;
    const key = shortcut ?? KEYS[e.key];
    if (!key) return;
    if (!shortcut && TARGET_ONLY.has(e.key)) keepKeyForTarget(e);
    else e.preventDefault();
    forwardKey(key);
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    if (val.length > FIELD_SEED.length) {
      sendQuietly(linkApi.sendRemoteInput(deviceId, val.substring(FIELD_SEED.length), undefined));
    } else if (val.length === 0) {
      forwardKey('DELETE');
    }
    setTypedText(FIELD_SEED);
  };

  return { typedText, sendKey, sendText, handleKeyDown, handleInputChange };
}

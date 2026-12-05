import { useEffect } from 'react';
import type { WalkieTalkieBody } from '../../types/link';
import { collectSubscriptions } from '../../utils/subscriptions';
import { broadcastSignal } from './transport';
import { GUEST_LINK_ID, GUEST_PREFIX, type PendingGuest } from './walkieTypes';
import { link } from '../../bridge/link';

/** The session hook's reactions to native events. Read through a ref, so the listeners registered once per
 *  mount always reach the current render's handlers. */
export interface WalkieEventHandlers {
  signal: (from: string, type: string, body: WalkieTalkieBody) => void;
  /** Host side: a guest connected by IP and waits for Accept or Reject on the PIN. */
  guestPending: (guest: PendingGuest) => void;
  /** Host side: a trusted device skips the PIN prompt, so there is no Accept to wait for. */
  guestAdmitted: (connId: string, remoteAddress: string, deviceName: string) => void;
  guestLeft: (connId: string) => void;
  /** Guest side: the PIN both ends derived, to compare with the host's. */
  pinComputed: (pin: string) => void;
  hostEnded: (reason?: string) => void;
  hostClosed: (reason: string) => void;
  hostError: (message: string) => void;
  deviceDisconnected: (deviceId: string) => void;
}

/**
 * Subscribes to every Walkie Talkie event for the life of the component and asks paired devices whether
 * they are hosting. There is no teardown of the session here: it lives only in the component, which
 * App.tsx keeps mounted, and it ends only through an explicit leave.
 */
export function useWalkieEvents(handlers: { readonly current: WalkieEventHandlers }): void {
  useEffect(() => {
    const [events, unsubscribeAll] = collectSubscriptions(link);
    const h = () => handlers.current;
    events.onWalkieTalkieSignal?.((deviceId, type, body) => h().signal(deviceId, type, body));
    void broadcastSignal('session-query', {});

    // Host side: guests connecting by IP while this device hosts.
    events.onWalkieTalkieGuestPinPending?.((connId, pin, remoteAddress, deviceName) =>
      h().guestPending({ connId, pin, remoteAddress, deviceName }),
    );
    events.onWalkieTalkieGuestJoined?.((connId, remoteAddress, deviceName) => h().guestAdmitted(connId, remoteAddress, deviceName));
    events.onWalkieTalkieGuestSignal?.((connId, type, body) => h().signal(GUEST_PREFIX + connId, type, body));
    events.onWalkieTalkieGuestLeft?.((connId) => h().guestLeft(connId));

    // Guest side: this device joining another session by IP.
    events.onWalkieTalkieGuestPinComputed?.((pin) => h().pinComputed(pin));
    events.onWalkieTalkieHostSignal?.((type, body) => h().signal(GUEST_LINK_ID, type, body));
    events.onWalkieTalkieHostEnded?.((reason) => h().hostEnded(reason));
    events.onWalkieTalkieHostClosed?.((reason) => h().hostClosed(reason));
    events.onWalkieTalkieHostError?.((message) => h().hostError(message));

    events.onDeviceDisconnected?.((deviceId) => h().deviceDisconnected(deviceId));
    return unsubscribeAll;
  }, [handlers]);
}

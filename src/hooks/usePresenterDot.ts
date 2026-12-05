import { useEffect, useRef, useState } from 'react';
import { collectSubscriptions } from '../utils/subscriptions';
import type { PresenterMoveHandler } from '../components/PresenterDotOverlay';
import { link as linkApi } from '../bridge/link';


/**
 * Mobile-to-mobile presenter: the peer currently moving this device's pointer dot, set on its first
 * position update and cleared on stop or close.
 */
export function usePresenterDot() {
  const [presenterDotSourceDeviceId, setPresenterDotSourceDeviceId] = useState<string | null>(null);
  const presenterMoveHandlerRef = useRef<PresenterMoveHandler | null>(null);

  useEffect(() => {
    const [events, unsubscribeAll] = collectSubscriptions(linkApi);
    // The single subscriber for pointer-dot updates, forwarding each one to the mounted
    // PresenterDotOverlay through presenterMoveHandlerRef.
    events.onPresenterPositionReceived?.((deviceId: string, dx: number, dy: number, stop: boolean) => {
      if (stop) {
        setPresenterDotSourceDeviceId(null);
        presenterMoveHandlerRef.current?.(dx, dy, true);
      } else {
        setPresenterDotSourceDeviceId((prev) => prev ?? deviceId);
        presenterMoveHandlerRef.current?.(dx, dy, false);
      }
    });
    return unsubscribeAll;
  }, []);

  return { presenterDotSourceDeviceId, setPresenterDotSourceDeviceId, presenterMoveHandlerRef };
}

import type { InputGuestMode } from '../types/link';

/** A feature that can ask this device's user to let a guest in. Input guests are told apart by their mode. */
export type GuestFeature = 'audioSink' | 'remoteMic' | 'walkie' | 'joystick' | 'portal' | `input:${InputGuestMode}`;

// Which features' own screens are showing right now. A screen that is open answers its requests itself
// (with its own extras, such as the portal's save folder); every other request goes to the app-wide prompt
// (components/app/GuestRequestCenter.tsx), so a request reaches the user wherever they are in the app.
const claims = new Map<GuestFeature, number>();

/** Marks `feature`'s screen as showing its own requests; call the returned function when it stops. */
export function claimGuestRequests(feature: GuestFeature): () => void {
  claims.set(feature, (claims.get(feature) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (claims.get(feature) ?? 1) - 1;
    if (left > 0) claims.set(feature, left);
    else claims.delete(feature);
  };
}

/** Whether `feature`'s own screen is showing, so the app-wide prompt leaves its requests to it. */
export function isGuestRequestClaimed(feature: GuestFeature): boolean {
  return (claims.get(feature) ?? 0) > 0;
}

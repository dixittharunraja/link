import { useEffect, useState } from 'react';
import { link } from '../bridge/link';
import { t } from '../i18n';
import { errorMessage } from '../utils/errors';
import { claimGuestRequests, isGuestRequestClaimed, type GuestFeature } from '../utils/guestRequests';
import { collectSubscriptions } from '../utils/subscriptions';
import { toast } from '../utils/toast';

/** Someone asking to join one of this device's sessions, waiting for an answer. */
export interface GuestRequest {
  feature: GuestFeature;
  connId: string;
  pin: string;
  remoteAddress: string;
  deviceName?: string;
}

export type GuestAnswer = 'accept' | 'reject' | 'block';

type Answer = (connId: string) => Promise<unknown>;

// The native calls each feature answers through; input guests share one set whatever their mode.
function answerCalls(feature: GuestFeature): Record<GuestAnswer, Answer> {
  switch (feature) {
    case 'audioSink':
      return { accept: (id) => link.acceptAudioSinkGuest(id), reject: (id) => link.rejectAudioSinkGuest(id), block: (id) => link.blockAudioSinkGuest(id) };
    case 'remoteMic':
      return { accept: (id) => link.acceptRemoteMicGuest(id), reject: (id) => link.rejectRemoteMicGuest(id), block: (id) => link.blockRemoteMicGuest(id) };
    case 'walkie':
      return { accept: (id) => link.acceptWalkieTalkieGuest(id), reject: (id) => link.rejectWalkieTalkieGuest(id), block: (id) => link.blockWalkieTalkieGuest(id) };
    case 'joystick':
      return { accept: (id) => link.acceptJoystickGuest(id), reject: (id) => link.rejectJoystickGuest(id), block: (id) => link.blockJoystickGuest(id) };
    case 'portal':
      // Received files go to the default folder (Downloads\Link); the Files screen lets the user pick another.
      return { accept: (id) => link.acceptPortalGuest(id), reject: (id) => link.rejectPortalGuest(id), block: (id) => link.blockPortalGuest(id) };
    default:
      return { accept: (id) => link.acceptInputGuest(id), reject: (id) => link.rejectInputGuest(id), block: (id) => link.blockInputGuest(id) };
  }
}

/**
 * Collects join requests for every feature whose own screen is not open, so they can be answered from anywhere
 * in the app. Mounted once, at the app root.
 */
export function useGuestRequests() {
  const [requests, setRequests] = useState<GuestRequest[]>([]);

  useEffect(() => {
    const [events, unsubscribeAll] = collectSubscriptions(link);
    const add = (feature: GuestFeature) => (connId: string, pin: string, remoteAddress: string, deviceName?: string) => {
      // The feature's screen is open and shows the request itself.
      if (isGuestRequestClaimed(feature)) return;
      setRequests((prev) => [...prev.filter((r) => !(r.feature === feature && r.connId === connId)), { feature, connId, pin, remoteAddress, deviceName }]);
    };
    events.onAudioSinkGuestPinPending(add('audioSink'));
    events.onRemoteMicGuestPinPending(add('remoteMic'));
    events.onWalkieTalkieGuestPinPending(add('walkie'));
    events.onJoystickGuestPinPending(add('joystick'));
    events.onPortalGuestPinPending(add('portal'));
    events.onInputGuestPinPending((connId, pin, remoteAddress, name, mode) => add(`input:${mode}`)(connId, pin, remoteAddress, name));
    return unsubscribeAll;
  }, []);

  const answer = async (request: GuestRequest, choice: GuestAnswer) => {
    setRequests((prev) => prev.filter((r) => r !== request));
    try {
      await answerCalls(request.feature)[choice](request.connId);
    } catch (err) {
      // Usually the guest gave up and its request expired; either way the user should know it did not go through.
      toast.error(t('common.guestRequest.failed', { reason: errorMessage(err) }));
    }
  };

  return { requests, answer };
}

/** Called by a feature's screen while it is open, so its requests show there instead of app-wide. */
export function useClaimGuestRequests(feature: GuestFeature, active = true): void {
  useEffect(() => (active ? claimGuestRequests(feature) : undefined), [feature, active]);
}

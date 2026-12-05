import type { LinkApi, WalkieTalkieBody } from '../../types/link';
import { GUEST_LINK_ID, guestConnId, isGuestId } from './walkieTypes';
import { link } from '../../bridge/link';

const PACKET_PREFIX = 'link.walkietalkie.';

/** The packet kind without its namespace ('join-request' for 'link.walkietalkie.join-request'). */
export const signalKind = (type: string): string => type.replace(PACKET_PREFIX, '');

const api = (): LinkApi => link;

/** Resolves true once the native side took the packet, false if it refused or failed. Never rejects:
 *  most signals are best effort (a lost one shows up as a failed peer connection), and the few that
 *  matter check the result. */
async function deliver(call: () => Promise<unknown> | undefined): Promise<boolean> {
  try {
    await call();
    return true;
  } catch {
    return false;
  }
}

/** Picks one of three transports for the same link.walkietalkie.* messages from the shape of the
 *  target id (see GUEST_PREFIX and GUEST_LINK_ID). */
export function sendSignal(targetId: string, type: string, body: WalkieTalkieBody = {}): Promise<boolean> {
  const packet = PACKET_PREFIX + type;
  if (isGuestId(targetId)) return deliver(() => api().sendWalkieTalkieGuestSignal(guestConnId(targetId), packet, body));
  if (targetId === GUEST_LINK_ID) return deliver(() => api().sendWalkieTalkieGuestMessage(packet, body));
  return deliver(() => api().sendWalkieTalkieSignal(targetId, packet, body));
}

export function broadcastSignal(type: string, body: WalkieTalkieBody = {}): Promise<boolean> {
  return deliver(() => api().broadcastWalkieTalkieSignal(PACKET_PREFIX + type, body));
}

// No STUN/TURN: the app is LAN-only, so host ICE candidates are enough.
export const RTC_CONFIG: RTCConfiguration = { iceServers: [] };

// Hub and spoke: every participant connects only to the coordinator (the device that started the
// session) and uploads its mic once. The coordinator builds a per-participant Web Audio mix that
// excludes that participant's own voice and sends it back as one track, so each participant's
// cost stays constant while the coordinator does the mixing.
//
// Signaling (membership, SDP, ICE) travels as link.walkietalkie.* packets over the trusted
// connection, relayed unchanged by core/host.rs and LinkPlugin.java, or over the guest channel
// for unpaired devices. Every member, paired or guest, connects to the coordinator directly, up to
// MAX_PARTICIPANTS including the coordinator; joiners beyond that are rejected as full.
export const MAX_PARTICIPANTS = 64;

// Stands in for a device id for guest connections on the coordinator (guests are unpaired and
// have none): the prefix plus their connId is used for members, peer connection keys and
// send() targets.
export const GUEST_PREFIX = 'guest:';
// On a guest, the id for "the coordinator over the guest signaling channel"; a guest has exactly
// one connection and does not need the coordinator's device id.
export const GUEST_LINK_ID = '__walkie_talkie_guest_link__';

export const isGuestId = (id: string): boolean => id.startsWith(GUEST_PREFIX);
export const guestConnId = (id: string): string => id.slice(GUEST_PREFIX.length);

export interface Member {
  deviceId: string;
  name: string;
}

export interface PendingGuest {
  connId: string;
  pin: string;
  remoteAddress: string;
  deviceName?: string;
}

export interface DiscoveredSession {
  sessionId: string;
  name: string;
}

export type GuestJoinPhase = 'idle' | 'connecting' | 'waiting-pin' | 'error';

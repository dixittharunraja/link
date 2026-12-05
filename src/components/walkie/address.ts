import type { PeerDevice } from '../../types/peer';

/** Accepts a scanned `link:<addresses>:<port>` code as well as a typed address list. */
export function stripLinkScheme(raw: string): string {
  const clean = raw.trim();
  if (!clean.startsWith('link:')) return clean;
  return clean.split(':')[1];
}

/** A host lists every address it has (Wi-Fi, VPN, virtual adapters); the native client tries them all
 *  and keeps the one that answers, so none may be dropped here. */
export function guestHostList(raw: string): string {
  return stripLinkScheme(raw).split(',').map((h) => h.trim()).filter(Boolean).join(',');
}

/** The bare IPs in an address list, with any port suffix and brackets removed. */
export function addressCandidates(list: string): string[] {
  return list
    .split(',')
    .map((c) => c.trim())
    .filter(Boolean)
    .map((c) => c.split(':')[0].replace(/^\[|\]$/g, '').trim())
    .filter(Boolean);
}

/** The paired device that owns one of `candidates`, if any. */
export function findPairedPeer(peers: Map<string, PeerDevice>, candidates: string[]): PeerDevice | undefined {
  for (const peer of peers.values()) {
    if (!peer.trusted) continue;
    const peerIps = [peer.ipAddress, ...((peer as PeerDevice & { ipAddresses?: string[] }).ipAddresses ?? [])].filter(Boolean);
    if (candidates.some((c) => peerIps.includes(c))) return peer;
  }
  return undefined;
}

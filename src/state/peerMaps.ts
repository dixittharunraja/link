import type { PeerDevice } from '../types/peer';

export type PeerMap = Map<string, PeerDevice>;

/**
 * A new Map whose entry for `id` (if any) was changed in place by `mutate`. The peer object itself is
 * shared with the previous Map on purpose: this is how the device list has always been updated, and
 * components compare the Map, not the entries.
 */
export function mutatePeer(prev: PeerMap, id: string, mutate: (peer: PeerDevice) => void): PeerMap {
  const copy = new Map(prev);
  const peer = copy.get(id);
  if (peer) mutate(peer);
  return copy;
}

/** A new Map whose entry for `id` (if any) is replaced by `update(entry)`. */
export function replacePeer(prev: PeerMap, id: string, update: (peer: PeerDevice) => PeerDevice): PeerMap {
  const copy = new Map(prev);
  const peer = copy.get(id);
  if (peer) copy.set(id, update(peer));
  return copy;
}

/** A new Map without `key`. */
export function withoutKey<V>(prev: Map<string, V>, key: string): Map<string, V> {
  const copy = new Map(prev);
  copy.delete(key);
  return copy;
}

/** A new Map with `key` set to `value`. */
export function withEntry<V>(prev: Map<string, V>, key: string, value: V): Map<string, V> {
  const copy = new Map(prev);
  copy.set(key, value);
  return copy;
}

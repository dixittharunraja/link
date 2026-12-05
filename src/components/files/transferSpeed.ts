import { formatSpeed } from '../../i18n';

/** Where a transfer's speed is measured from: when it started and how many bytes had moved by then. */
export interface SpeedStart {
  time: number;
  bytes: number;
}

/**
 * The average speed since `start` ("1.2 MB/s"), or '' until there is something to measure: no bytes moved yet,
 * or less than a fifth of a second gone, when one burst would read as an absurd speed.
 */
export function transferSpeed(start: SpeedStart | null, bytes: number, now = Date.now()): string {
  if (!start || bytes <= start.bytes) return '';
  const elapsed = (now - start.time) / 1000;
  if (elapsed <= 0.2) return '';
  return formatSpeed((bytes - start.bytes) / elapsed);
}

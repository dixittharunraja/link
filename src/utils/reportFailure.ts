import { t, type MessageKey } from '../i18n';
import { errorMessage } from './errors';
import { toast } from './toast';

/**
 * Runs a call the user asked for without waiting on it, and shows its failure as an error notice (`key` gets the
 * reason as {reason}). `onFailure` runs first, to put back state that was changed before the call was confirmed.
 */
export function reportFailure(call: Promise<unknown> | undefined, key: MessageKey, onFailure?: () => void): void {
  Promise.resolve(call).catch((err: unknown) => {
    onFailure?.();
    toast.error(t(key, { reason: errorMessage(err) }));
  });
}

import { t } from '../../i18n';
import { errorMessage } from '../../utils/errors';
import { toast } from '../../utils/toast';

/**
 * Sends one piece of a continuous input stream (pointer moves, pen samples, typed keys). A failure is only
 * logged: these go out many times a second, a toast per failure would bury the screen, and a session that
 * really ended closes its overlay through onInputGuestClosed / onInputKicked anyway.
 */
export function sendQuietly(request: Promise<unknown> | undefined): void {
  Promise.resolve(request).catch((err: unknown) => console.warn('Remote input failed:', errorMessage(err)));
}

/**
 * Sends a discrete action the user pressed a button for (a slide key, a click, a system key). A failure is
 * shown, so a press that did nothing on the other device does not look like it worked. (The message's catalog is
 * loaded by the overlays that call this; this module stays free of it so the eager app shell can use sendQuietly.)
 */
export function sendOrReport(request: Promise<unknown> | undefined): void {
  Promise.resolve(request).catch((err: unknown) => toast.error(t('tools.input.sendFailed', { reason: errorMessage(err) })));
}

import { t } from '../../i18n';
import { errorMessage } from '../../utils/errors';
import { toast } from '../../utils/toast';
import '../../i18n/en/tools';

/**
 * Runs a guest's end/block action from a button, reporting a failure (a block that was not saved, a kick the
 * host did not take) instead of leaving it as an unhandled rejection the user never sees.
 */
export async function endGuestSafely(end: () => Promise<void>): Promise<void> {
  try {
    await end();
  } catch (err) {
    toast.error(t('tools.stopFailed', { reason: errorMessage(err) }));
  }
}

import { useEffect, type Dispatch } from 'react';
import { collectSubscriptions } from '../../utils/subscriptions';
import { toast } from '../../utils/toast';
import { t } from '../../i18n';
import type { PortalAction } from './portalState';
import { link as linkApi } from '../../bridge/link';
import '../../i18n/en/files';


/**
 * Turns the native portal's events into actions for portalReducer. Every subscription is undone when the tool
 * closes; otherwise each reopening would add another handler and every event (a finished download, say) would be
 * handled several times.
 */
export function usePortalEvents(dispatch: Dispatch<PortalAction>): void {
  useEffect(() => {
    const [api, unsubscribeAll] = collectSubscriptions(linkApi);

    api.onPortalGuestPinPending((connId, pin, remoteAddress, deviceName) => {
      dispatch({ type: 'guestPending', guest: { connId, pin, remoteAddress, deviceName } });
    });
    api.onPortalConnectionAdmitted((connId, deviceName) => dispatch({ type: 'connectionAdmitted', connId, deviceName }));
    api.onPortalConnectionClosed((connId) => dispatch({ type: 'connectionClosed', connId }));
    api.onPortalPeerFilesChanged((files) => dispatch({ type: 'peerFilesChanged', files }));
    api.onPortalTransferStarted((connId, name, size) => dispatch({ type: 'transferStarted', connId, name, size, at: Date.now() }));
    api.onPortalTransferProgress((connId, received) => dispatch({ type: 'transferProgress', connId, received }));
    api.onPortalTransferComplete((connId, destPath) => dispatch({ type: 'transferComplete', connId, destPath }));
    api.onPortalError((message) => dispatch({ type: 'portalError', message }));
    api.onPortalStopped(() => {
      dispatch({ type: 'stoppedIdle' });
      toast.info(t('files.transfer.stoppedIdle'));
    });
    api.onPortalPinComputed((pin) => dispatch({ type: 'pinComputed', pin }));
    api.onPortalAdmitted((peerName) => dispatch({ type: 'admitted', peerName }));
    api.onPortalFileStarted((index, count, name) => dispatch({ type: 'fileStarted', index, count, name, at: Date.now() }));
    api.onPortalSendProgress((sent, total) => dispatch({ type: 'sendProgress', sent, total }));
    api.onPortalSendComplete(() => dispatch({ type: 'sendComplete' }));
    api.onPortalEnded(() => dispatch({ type: 'portalEnded' }));
    api.onPortalClosed((reason) => dispatch({ type: 'portalClosed', reason }));

    return unsubscribeAll;
  }, [dispatch]);
}

import type React from 'react';
import { t } from '../../i18n';
import { errorMessage } from '../../utils/errors';
import { toast } from '../../utils/toast';

/** A guest asking to join a hosted audio session, waiting for this device to answer. */
export interface PendingAudioGuest {
  connId: string;
  pin: string;
  remoteAddress: string;
  deviceName?: string;
}

/**
 * Runs a host-side action the user asked for (kick, block, answer a guest) and shows it when it fails, so a
 * press that did nothing does not look like it worked. The callers' catalog (tools) is already loaded.
 */
export function reportFailure(request: Promise<unknown> | undefined, message: (reason: string) => string = (reason) => t('tools.actionFailed', { reason })): void {
  Promise.resolve(request).catch((err: unknown) => toast.error(message(errorMessage(err))));
}

/** Answers a waiting guest: the request leaves the list at once and a failed answer is shown. */
export function answerGuest(
  answer: (connId: string) => Promise<unknown> | undefined,
  connId: string,
  setPending: React.Dispatch<React.SetStateAction<PendingAudioGuest[]>>,
): void {
  setPending((prev) => prev.filter((g) => g.connId !== connId));
  reportFailure(answer(connId));
}

/** Adds or replaces a waiting guest (a guest that asks again replaces its earlier request). */
export function addPendingGuest(
  setPending: React.Dispatch<React.SetStateAction<PendingAudioGuest[]>>,
  guest: PendingAudioGuest,
): void {
  setPending((prev) => [...prev.filter((g) => g.connId !== guest.connId), guest]);
}

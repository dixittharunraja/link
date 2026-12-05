import type React from 'react';
import { useDialogFocus } from '../../hooks/useDialogFocus';
import { useEscapeAndBack } from '../../hooks/useEscapeAndBack';

/**
 * The keyboard contract of a full-screen remote overlay, the same as any modal dialog: focus moves in when
 * it opens and back to the opener when it closes, Tab stays inside, and Escape or Android Back closes it.
 * `ref` is the element with role="dialog"; give it tabIndex={-1} so it can hold focus itself.
 */
export function useOverlayDialog(ref: React.RefObject<HTMLElement | null>, onClose: () => void, open = true): void {
  useDialogFocus(ref, open);
  useEscapeAndBack(onClose, open);
}

/**
 * For a key the overlay forwards to the other device (from its hidden typing field): the key belongs to the
 * target, so it must not also close the overlay (Escape) or move focus (Tab). Both of those listen on
 * document/window, which React's stopPropagation keeps the event from reaching.
 */
export function keepKeyForTarget(e: React.KeyboardEvent): void {
  e.preventDefault();
  e.stopPropagation();
}

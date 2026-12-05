/** The text of a rejection or thrown value. Tauri commands reject with a plain string, the Android plugin and
 *  the browser with an Error, so `err.message` alone is often undefined. */
export function errorMessage(err: unknown, fallback = 'unknown error'): string {
  if (typeof err === 'string') return err || fallback;
  if (err instanceof Error) return err.message || fallback;
  if (err && typeof err === 'object' && 'message' in err && typeof err.message === 'string') {
    return err.message || fallback;
  }
  return fallback;
}

/** The codes native code rejects with (core/error.rs on the desktop, LinkErrorCode.java on the phone). */
export type LinkErrorCode = 'cancelled' | 'version' | 'unsupported' | 'permissionDenied' | 'notFound' | 'refused' | 'unreachable' | 'other';

const CODES: readonly string[] = ['cancelled', 'version', 'unsupported', 'permissionDenied', 'notFound', 'refused', 'unreachable', 'other'];

export function asErrorCode(value: unknown): LinkErrorCode {
  return typeof value === 'string' && CODES.includes(value) ? (value as LinkErrorCode) : 'other';
}

/** A failed native call: decide by `code`, never by the message, which is English text for the log. */
export class LinkError extends Error {
  readonly code: LinkErrorCode;

  constructor(code: LinkErrorCode, message: string) {
    super(message);
    this.name = 'LinkError';
    this.code = code;
  }
}

/** Turns whatever a native call rejected with ({code, message}, a string or an Error) into a LinkError. */
export function toLinkError(err: unknown): LinkError {
  if (err instanceof LinkError) return err;
  if (err && typeof err === 'object' && 'code' in err) return new LinkError(asErrorCode(err.code), errorMessage(err));
  return new LinkError('other', errorMessage(err));
}

/** The code of a rejection; 'other' for anything that did not come with one. */
export function errorCode(err: unknown): LinkErrorCode {
  return toLinkError(err).code;
}

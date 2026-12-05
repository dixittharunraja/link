import { describe, expect, it, vi } from 'vitest';
import { handleListenerSessionEnd, mapCloseReasonToError } from './audio';

describe('mapCloseReasonToError', () => {
  it('treats clean closes as no error', () => {
    for (const reason of [undefined, '', '1000', 'code 1001', 'normal closure', 'clean', 'closed']) {
      expect(mapCloseReasonToError(reason)).toBeNull();
    }
  });

  it('names host decisions and passes anything else through', () => {
    expect(mapCloseReasonToError('rejected by host')).toBe('Rejected by host');
    expect(mapCloseReasonToError('blocked')).toBe('Rejected by host');
    expect(mapCloseReasonToError('removed by host')).toBe('Removed by host');
    expect(mapCloseReasonToError('connection reset')).toBe('connection reset');
  });
});

describe('handleListenerSessionEnd', () => {
  it('resets the session and reports a removal by the host', () => {
    const setPhase = vi.fn();
    const setHost = vi.fn();
    const setPin = vi.fn();
    const setError = vi.fn();
    handleListenerSessionEnd('removed by host', setPhase, setHost, setPin, setError);
    expect(setPhase).toHaveBeenCalledWith('idle');
    expect(setHost).toHaveBeenCalledWith(null);
    expect(setPin).toHaveBeenCalledWith(null);
    expect(setError).toHaveBeenCalledWith('Removed by host');
    handleListenerSessionEnd('ended', setPhase, setHost, setPin, setError);
    expect(setError).toHaveBeenLastCalledWith(null);
  });
});

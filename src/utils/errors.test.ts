import { describe, expect, it } from 'vitest';
import { errorCode, errorMessage, LinkError, toLinkError } from './errors';

describe('errorMessage', () => {
  it('reads strings, Errors and message-bearing objects', () => {
    expect(errorMessage('denied')).toBe('denied');
    expect(errorMessage(new Error('nope'))).toBe('nope');
    expect(errorMessage({ message: 'plugin said no' })).toBe('plugin said no');
  });

  it('falls back when there is no usable text', () => {
    expect(errorMessage('')).toBe('unknown error');
    expect(errorMessage(new Error(''))).toBe('unknown error');
    expect(errorMessage({ message: '' }, 'fallback')).toBe('fallback');
    expect(errorMessage({ message: 42 })).toBe('unknown error');
    expect(errorMessage(null)).toBe('unknown error');
    expect(errorMessage(undefined, 'x')).toBe('x');
  });
});

describe('toLinkError', () => {
  it('keeps the code native code rejected with, and the message', () => {
    const err = toLinkError({ code: 'version', message: 'Update Link' });
    expect(err).toBeInstanceOf(LinkError);
    expect(err.code).toBe('version');
    expect(err.message).toBe('Update Link');
  });

  it('treats strings, plain errors and unknown codes as other', () => {
    expect(errorCode('boom')).toBe('other');
    expect(errorCode(new Error('boom'))).toBe('other');
    expect(errorCode({ code: 'nonsense', message: 'x' })).toBe('other');
    expect(toLinkError('boom').message).toBe('boom');
  });

  it('passes a LinkError through unchanged', () => {
    const original = new LinkError('cancelled', 'Not saved');
    expect(toLinkError(original)).toBe(original);
    expect(errorMessage(original)).toBe('Not saved');
  });
});

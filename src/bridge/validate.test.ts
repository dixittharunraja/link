import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  InvalidPayload, asBool, asNullableStr, asStr, bool, guard, json, list, num, obj, oneOf, optBool, optNum, optStr,
  reply, reportInvalid, str, strings, tuple,
} from './validate';

let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('field readers', () => {
  const o = { s: 'x', n: 2, b: true, one: 1, zero: 0, t: 'true', f: 'false', nil: null, inf: Infinity };

  it('read the type they name and refuse anything else', () => {
    expect(str(o, 's')).toBe('x');
    expect(() => str(o, 'n')).toThrow(InvalidPayload);
    expect(optStr(o, 'nil')).toBeUndefined();
    expect(optStr(o, 'missing')).toBeUndefined();
    expect(() => optStr(o, 'n')).toThrow('n: expected a string');
    expect(num(o, 'n')).toBe(2);
    expect(() => num(o, 'inf')).toThrow(InvalidPayload);
    expect(optNum(o, 'nil')).toBeUndefined();
    expect(optNum(o, 'n')).toBe(2);
  });

  it('accept the boolean spellings Java helpers and old peers use', () => {
    expect([optBool(o, 'b'), optBool(o, 'one'), optBool(o, 'zero'), optBool(o, 't'), optBool(o, 'f')]).toEqual([true, true, false, true, false]);
    expect(optBool(o, 'nil')).toBeUndefined();
    expect(() => optBool(o, 'n')).toThrow(InvalidPayload);
    expect(bool(o, 'b')).toBe(true);
    expect(() => bool(o, 'missing')).toThrow(InvalidPayload);
  });

  it('check enumerations, objects and tuples', () => {
    expect(oneOf({ k: 'a' }, 'k', ['a', 'b'] as const)).toBe('a');
    expect(oneOf({}, 'k', ['a'] as const)).toBeUndefined();
    expect(() => oneOf({ k: 'c' }, 'k', ['a', 'b'] as const)).toThrow('k: expected a|b');
    expect(obj({ a: 1 })).toEqual({ a: 1 });
    expect(() => obj([])).toThrow(InvalidPayload);
    expect(() => obj(null, 'body')).toThrow('body: expected an object');
    expect(tuple([1, 2], 2)).toEqual([1, 2]);
    expect(() => tuple([1], 2)).toThrow(InvalidPayload);
    expect(() => tuple({}, 0)).toThrow(InvalidPayload);
  });

  it('parse nested JSON strings and leave values that are already parsed', () => {
    expect(json('{"a":1}', 'body')).toEqual({ a: 1 });
    expect(json({ a: 1 }, 'body')).toEqual({ a: 1 });
    expect(() => json('{', 'body')).toThrow('body: expected JSON');
  });

  it('read bare replies', () => {
    expect(asStr('x')).toBe('x');
    expect(() => asStr(1)).toThrow(InvalidPayload);
    expect(asBool(false)).toBe(false);
    expect(() => asBool('false')).toThrow(InvalidPayload);
    expect(asNullableStr(null)).toBeNull();
    expect(asNullableStr(undefined)).toBeNull();
    expect(asNullableStr('t')).toBe('t');
  });
});

describe('lists', () => {
  it('drop bad items one by one, reporting them', () => {
    expect(list([1, 'a', 2], (v) => (typeof v === 'number' ? v : obj(v)), 'nums')).toEqual([1, 2]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('nums[]'));
    expect(list(null, String)).toEqual([]);
    expect(() => list('x', String, 'xs')).toThrow('xs: expected an array');
    expect(strings(['a', 1, 'b'], 'names')).toEqual(['a', 'b']);
  });

  it('let a bug in the item parser through instead of hiding it', () => {
    expect(() => list([1], () => { throw new TypeError('bug'); })).toThrow(TypeError);
  });
});

describe('guard and reply', () => {
  it('returns the parsed value or null, and reports a payload at most once a minute per name', () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    expect(guard('evt-a', (v: unknown) => str(obj(v), 'id'), { id: 'x' })).toBe('x');
    expect(guard('evt-a', (v: unknown) => str(obj(v), 'id'), {})).toBeNull();
    expect(guard('evt-a', (v: unknown) => str(obj(v), 'id'), 5)).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith('[bridge] dropped invalid evt-a: id: expected a string');
    reportInvalid('evt-b', 'plain reason');
    expect(warn).toHaveBeenLastCalledWith('[bridge] dropped invalid evt-b: plain reason');
    vi.setSystemTime(1_000_000 + 61_000);
    expect(guard('evt-a', (v: unknown) => str(obj(v), 'id'), {})).toBeNull();
    expect(warn).toHaveBeenCalledTimes(3);
  });

  it('does not swallow errors that are not about the payload', () => {
    expect(() => guard('evt-c', () => { throw new RangeError('bug'); }, 1)).toThrow(RangeError);
  });

  it('turns a malformed reply into an Error the caller can catch', () => {
    const parse = reply('get_thing', (v) => str(obj(v), 'name'));
    expect(parse({ name: 'n' })).toBe('n');
    expect(() => parse({})).toThrow('The native side sent an invalid reply to get_thing.');
  });
});

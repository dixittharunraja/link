// Small, dependency-free readers for JSON that crosses the native boundary: Tauri events and command replies,
// Android plugin results, and packet bodies written by another device. Each reader either returns a value of the
// type it names or throws InvalidPayload; `guard` and `reply` turn that into "drop the event" or "reject the
// call". Extra fields are always ignored, and `null` is accepted wherever a field is optional, because serde
// writes `None` as null and the Java side omits it.

type Obj = Record<string, unknown>;

export class InvalidPayload extends Error {}

function fail(field: string, expected: string): never {
  throw new InvalidPayload(`${field}: expected ${expected}`);
}

export const isObj = (value: unknown): value is Obj =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function obj(value: unknown, field = 'payload'): Obj {
  return isObj(value) ? value : fail(field, 'an object');
}

export function str(o: Obj, key: string): string {
  const v = o[key];
  return typeof v === 'string' ? v : fail(key, 'a string');
}

export function optStr(o: Obj, key: string): string | undefined {
  const v = o[key];
  if (v == null) return undefined;
  return typeof v === 'string' ? v : fail(key, 'a string');
}

export function num(o: Obj, key: string): number {
  const v = o[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : fail(key, 'a number');
}

export function optNum(o: Obj, key: string): number | undefined {
  return o[key] == null ? undefined : num(o, key);
}

/** A boolean, also accepting the 0/1 and "true"/"false" some Java helpers and older peers write. */
export function optBool(o: Obj, key: string): boolean | undefined {
  const v = o[key];
  if (v == null) return undefined;
  if (typeof v === 'boolean') return v;
  if (v === 1 || v === 'true') return true;
  if (v === 0 || v === 'false') return false;
  return fail(key, 'a boolean');
}

export function bool(o: Obj, key: string): boolean {
  const v = optBool(o, key);
  return v === undefined ? fail(key, 'a boolean') : v;
}

export function oneOf<T extends string>(o: Obj, key: string, values: readonly T[]): T | undefined {
  const v = optStr(o, key);
  if (v === undefined) return undefined;
  return (values as readonly string[]).includes(v) ? (v as T) : fail(key, values.join('|'));
}

/**
 * A list whose bad items are dropped one by one (and reported), so one odd entry from a peer does not hide the
 * rest. Anything other than an array or null fails.
 */
export function list<T>(value: unknown, item: (v: unknown) => T, field = 'list'): T[] {
  if (value == null) return [];
  if (!Array.isArray(value)) return fail(field, 'an array');
  const out: T[] = [];
  for (const entry of value) {
    try {
      out.push(item(entry));
    } catch (err) {
      if (!(err instanceof InvalidPayload)) throw err;
      reportInvalid(`${field}[]`, err);
    }
  }
  return out;
}

/** A tuple event: the first `min` elements must be there, later ones are optional. */
export function tuple(value: unknown, min: number): unknown[] {
  return Array.isArray(value) && value.length >= min ? value : fail('payload', `a tuple of at least ${min}`);
}

export const strings =(value: unknown, field = 'list'): string[] =>
  list(value, (v) => (typeof v === 'string' ? v : fail(field, 'strings')), field);

/** A nested value the native side sends as a JSON string (Android: appsJson, body, commands, message). */
export function json(value: unknown, field: string): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return fail(field, 'JSON');
  }
}

/** The value itself, for replies that are a bare string, boolean or nullable string. */
export const asStr = (v: unknown): string => (typeof v === 'string' ? v : fail('reply', 'a string'));
export const asBool = (v: unknown): boolean => (typeof v === 'boolean' ? v : fail('reply', 'a boolean'));
export const asNullableStr = (v: unknown): string | null => (v == null ? null : asStr(v));

// One warning per payload name per minute: a misbehaving peer can send hundreds of packets a second, and the
// point is to notice the bug, not to flood the console.
const REPORT_INTERVAL_MS = 60_000;
const lastReported = new Map<string, number>();

export function reportInvalid(name: string, err: unknown): void {
  const now = Date.now();
  const last = lastReported.get(name);
  if (last !== undefined && now - last < REPORT_INTERVAL_MS) return;
  lastReported.set(name, now);
  console.warn(`[bridge] dropped invalid ${name}: ${err instanceof Error ? err.message : String(err)}`);
}

/** Parses `value`, or reports it and returns null. For events, which are dropped when malformed. */
export function guard<I, T>(name: string, parse: (v: I) => T, value: I): T | null {
  try {
    return parse(value);
  } catch (err) {
    if (!(err instanceof InvalidPayload)) throw err;
    reportInvalid(name, err);
    return null;
  }
}

/** For a command reply: the parsed value, or a rejection the caller already handles like any failed call. */
export function reply<T>(name: string, parse: (v: unknown) => T): (value: unknown) => T {
  return (value) => {
    const parsed = guard(name, (v: unknown) => ({ ok: parse(v) }), value);
    if (parsed === null) throw new Error(`The native side sent an invalid reply to ${name}.`);
    return parsed.ok;
  };
}

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as ports from './ports';

// The QR codes are only right while these match the servers, so the native sources are read here
// and any drift fails the test.
const repo = resolve(__dirname, '../..');
const read = (path: string) => readFileSync(resolve(repo, path), 'utf8');

function constant(source: string, name: string): string {
  const match = source.match(new RegExp(`\\b${name}\\s*(?::\\s*u16)?\\s*=\\s*([^;]+);`));
  if (!match) throw new Error(`${name} not found`);
  return match[1].replace(/\/\/.*$/, '').trim();
}

// Evaluates "LINK_PORT + 3"-style expressions against the values resolved so far.
function evaluate(expr: string, known: Record<string, number>): number {
  return expr
    .replace(/crate::core::transport::/g, '')
    .split('+')
    .map((term) => term.trim())
    .reduce((sum, term) => sum + (/^\d+$/.test(term) ? Number(term) : known[term]), 0);
}

describe('port constants', () => {
  it('match the desktop servers', () => {
    const known: Record<string, number> = {};
    known.LINK_PORT = evaluate(constant(read('src-tauri/src/core/transport.rs'), 'LINK_PORT'), known);
    const audio = read('src-tauri/src/core/audio_sink.rs');
    known.AUDIO_SINK_PORT = evaluate(constant(audio, 'AUDIO_SINK_PORT'), known);
    known.REMOTE_MIC_PORT = evaluate(constant(audio, 'REMOTE_MIC_PORT'), known);
    known.PORTAL_PORT = evaluate(constant(read('src-tauri/src/core/portal.rs'), 'PORTAL_PORT'), known);
    known.WALKIE_TALKIE_PORT = evaluate(constant(read('src-tauri/src/core/walkie_talkie.rs'), 'WALKIE_TALKIE_PORT'), known);
    known.JOYSTICK_PORT = evaluate(constant(read('src-tauri/src/core/joystick_client.rs'), 'JOYSTICK_PORT'), known);
    known.INPUT_GUEST_PORT = evaluate(constant(read('src-tauri/src/core/input_guest.rs'), 'INPUT_GUEST_PORT'), known);

    expect(known).toEqual({ ...ports });
  });
});

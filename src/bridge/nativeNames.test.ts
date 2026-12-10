// The bridge reaches native code by name: a misspelt command still compiles and every UI test (which uses the fake
// link) still passes, but the call fails on a real device. This reads the sources on both sides and checks that
// every name the UI calls is registered on each platform that can reach it.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const repo = resolve(__dirname, '..', '..');
const read = (path: string) => readFileSync(join(repo, path), 'utf8');

function matches(source: string, pattern: RegExp): Set<string> {
  return new Set(Array.from(source.matchAll(pattern), (m) => m[1]));
}

const invoked = /\b(?:invoke|call)(?:<[^>(]*>)?\(\s*'([a-z_0-9]+)'/g;

const listed = (path: string, open: string) => matches(read(path).split(open)[1]?.split(']')[0] ?? '', /(?:\w+::)*(\w+)\s*,?/g);

// The shared list (link_commands! in commands/mod.rs) plus what the host adds to it.
function registered(host: string): Set<string> {
  return new Set([...listed('src-tauri/src/commands/mod.rs', 'generate_handler!['), ...listed(host, 'link_commands![')]);
}

describe('native command names', () => {
  it('every command the bridge invokes is registered in the desktop invoke handler', () => {
    const called = matches(read('src/bridge/native.ts'), invoked);
    expect(called.size).toBeGreaterThan(100);
    expect([...called].filter((name) => !registered('src-tauri/src/desktop.rs').has(name))).toEqual([]);
  });

  it('every command a phone can reach is registered in the phone invoke handler', () => {
    // A call behind a feature the phone does not report (has('virtualCamera', ...)) never reaches the core there.
    const phoneLines = read('src/bridge/native.ts')
      .split('\n')
      .filter((line) => !/\bhas\('(virtualCamera|h264|recentPhotos|driveMount|commands|joystickHost)'/.test(line))
      .join('\n');
    const called = matches(phoneLines, invoked);
    expect(called.size).toBeGreaterThan(100);
    expect([...called].filter((name) => !registered('src-tauri/src/mobile.rs').has(name))).toEqual([]);
  });
});

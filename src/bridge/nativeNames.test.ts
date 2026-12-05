// The bridges reach native code by name: a misspelt command still compiles and every UI test (which uses the fake
// link) still passes, but the call fails on a real device. This reads the sources on both sides and checks that
// every name the UI calls exists natively.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const repo = resolve(__dirname, '..', '..');
const read = (path: string) => readFileSync(join(repo, path), 'utf8');

function matches(source: string, pattern: RegExp): Set<string> {
  return new Set(Array.from(source.matchAll(pattern), (m) => m[1]));
}

function javaFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? javaFiles(path) : name.endsWith('.java') ? [path] : [];
  });
}

describe('native command names', () => {
  it('every command the desktop bridge invokes is registered in the Rust invoke handler', () => {
    const called = matches(read('src/bridge/desktop.ts'), /\b(?:invoke|call)(?:<[^>(]*>)?\(\s*'([a-z_0-9]+)'/g);
    const handler = read('src-tauri/src/desktop.rs').split('generate_handler![')[1]?.split(']')[0] ?? '';
    const registered = matches(handler, /(?:\w+::)*(\w+)\s*,?/g);

    expect(called.size).toBeGreaterThan(100);
    expect([...called].filter((name) => !registered.has(name))).toEqual([]);
  });

  it('every method the Android bridge calls is a @LinkMethod in the Java plugin', () => {
    const source = read('src/bridge/android.ts');
    const called = new Set([
      ...matches(source, /\bnative\.([A-Za-z0-9_]+)\(/g),
      ...matches(source, /\b(?:ask|run)\(\s*'([A-Za-z0-9_]+)'/g),
    ]);
    const java = javaFiles(join(repo, 'src-tauri/android/java')).map((f) => readFileSync(f, 'utf8')).join('\n');
    const methods = matches(java, /@LinkMethod\s+(?:public\s+|protected\s+|private\s+)?(?:static\s+)?[\w<>[\]]+\s+(\w+)\s*\(/g);
    // Tauri's Plugin base class provides these two itself.
    methods.add('checkPermissions');
    methods.add('requestPermissions');

    expect(called.size).toBeGreaterThan(100);
    expect([...called].filter((name) => !methods.has(name))).toEqual([]);
  });
});

#!/usr/bin/env node
// Bundle size budget, run by `npm run size` (which builds first). Fails when the JavaScript that runs before
// the first screen grows past its budget, so a heavy import that slips into the startup path is caught in CI.
//
// Two numbers are checked, both gzip-compressed:
//   entry   - the entry chunk named in index.html plus every chunk it imports statically (React included).
//   startup - entry, plus this platform's bridge (the larger of the two is counted), the app shell it then loads
//             (the App chunk) and the static imports of both.
// Chunks loaded on demand (tabs, tools, overlays, the other platform's bridge) are not counted.
// When a change makes the app smaller, lower the budgets to about 10% above the new sizes.
import { readFileSync, existsSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// Measured 46.2 kB and 97.4 kB when set (the whole app was one 65.4 kB entry chunk plus React before the split).
const BUDGET_KB = { entry: 51, startup: 107 };

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = resolve(root, 'dist/renderer');
const htmlPath = resolve(dist, 'index.html');
if (!existsSync(htmlPath)) {
  console.error('size: dist/renderer/index.html not found; run `npx vite build --base=./` first.');
  process.exit(2);
}

const html = readFileSync(htmlPath, 'utf8');
const entryMatch = html.match(/<script[^>]+type="module"[^>]+src="\.\/([^"]+\.js)"/);
if (!entryMatch) {
  console.error('size: no module entry script in index.html');
  process.exit(2);
}

const read = (file) => readFileSync(resolve(dist, file));
const gzipKb = (file) => gzipSync(read(file), { level: 9 }).length / 1024;

// Minified chunks import siblings as `from"./x.js"` or a bare `import"./x.js"`; dynamic ones as `import("./x.js")`.
const STATIC_IMPORT = /(?:\bfrom|\bimport)\s*["']\.\/([^"']+\.js)["']/g;
const DYNAMIC_IMPORT = /import\(\s*["']\.\/([^"']+\.js)["']\s*\)/g;
const dir = (file) => file.slice(0, file.lastIndexOf('/') + 1);

function staticClosure(start, seen = new Set()) {
  const queue = [start];
  while (queue.length > 0) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    const code = read(file).toString('utf8');
    for (const [, dep] of code.matchAll(STATIC_IMPORT)) queue.push(dir(file) + dep);
  }
  return seen;
}

const entryFile = entryMatch[1];
const entry = staticClosure(entryFile);

// The app shell is the entry's dynamic import of App-*.js. Vite may list it in a __vite__mapDeps table instead of a
// literal import(), so look for the file name anywhere in the entry chunk.
const entryCode = read(entryFile).toString('utf8');
const shellName =
  [...entryCode.matchAll(DYNAMIC_IMPORT)].map((m) => m[1]).find((f) => /(^|\/)App-[\w-]+\.js$/.test(f)) ??
  entryCode.match(/(?:assets\/)?(App-[\w-]+\.js)/)?.[1];
const startup = new Set(entry);
if (shellName) staticClosure(dir(entryFile) + shellName.replace(/^.*\//, ''), startup);

const total = (files) => [...files].reduce((sum, f) => sum + gzipKb(f), 0);

// Each platform loads only its own bridge (desktop-*.js or android-*.js) before the shell; count the larger one.
const bridges = ['desktop', 'android']
  .map((name) => entryCode.match(new RegExp(`(${name}-[\\w-]+\\.js)`))?.[1])
  .filter(Boolean)
  .map((file) => [...staticClosure(dir(entryFile) + file)].filter((f) => !startup.has(f)));
const bridge = bridges.sort((a, b) => total(b) - total(a))[0] ?? [];
for (const f of bridge) startup.add(f);
const results = [
  { name: 'entry', files: entry, kb: total(entry), budget: BUDGET_KB.entry },
  { name: 'startup', files: startup, kb: total(startup), budget: BUDGET_KB.startup },
];

let failed = false;
for (const r of results) {
  const ok = r.kb <= r.budget;
  failed ||= !ok;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${r.name.padEnd(8)} ${r.kb.toFixed(2)} kB gzip (budget ${r.budget} kB, ${r.files.size} chunks)`);
  if (!ok) for (const f of r.files) console.log(`       ${f}  ${gzipKb(f).toFixed(2)} kB`);
}
if (!shellName) console.log('note: no App chunk found; startup counts only the entry.');
process.exit(failed ? 1 : 0);

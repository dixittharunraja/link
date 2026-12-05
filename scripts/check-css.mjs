// CSS hygiene, run by `npm run lint:css`:
//   1. every class a stylesheet styles is used somewhere in the app's code (no dead rules);
//   2. the number of !important declarations never grows past the ceiling below (lower it as they go).
// A class is "used" when its name appears in a .ts/.tsx file under src/, or when the code builds it from a prefix
// and a value.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Today's count. Many are phone-layout overrides that beat page rules with an id in their selector; removing one
// means checking the layout it guards, then lowering this number.
const IMPORTANT_CEILING = Number(process.env.CSS_IMPORTANT_CEILING ?? 490);

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
const css = [];
const code = [];
const walk = (dir) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (p.endsWith('.css')) css.push(p);
    else if (/\.(ts|tsx)$/.test(p) && !/\.test\.(ts|tsx)$/.test(p)) code.push(p);
  }
};
walk(root);

const source = code.map((f) => fs.readFileSync(f, 'utf8')).join('\n');
// Classes set by code other than ours: the browser, libraries, or the HTML shell.
const external = new Set(['active', 'dark', 'light', 'tv', 'mobile-app', 'link-fullscreen']);

const unused = [];
let important = 0;
for (const file of css) {
  const text = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  important += (text.match(/!important/g) ?? []).length;
  // Selectors only (the text before each "{"), so values like 0.5s are not read as classes.
  const selectors = text.match(/[^{}]+(?=\{)/g) ?? [];
  const classes = new Set();
  for (const sel of selectors) {
    if (sel.trim().startsWith('@')) continue;
    for (const m of sel.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)) classes.add(m[1]);
  }
  for (const cls of classes) {
    if (external.has(cls)) continue;
    // Built in code from a prefix and a value: `jo-cell-${dir}` covers .jo-cell-up and the rest.
    const built = [...cls.matchAll(/-+/g)].some((m) => source.includes(`${cls.slice(0, m.index + m[0].length)}\${`));
    if (!built && !new RegExp(`(^|[^\\w-])${cls.replace(/[-]/g, '\\-')}([^\\w-]|$)`).test(source)) {
      unused.push(`${path.relative(root, file)}: .${cls}`);
    }
  }
}

let failed = false;
if (unused.length) {
  failed = true;
  console.error(`Classes styled but never used (${unused.length}); remove their rules:\n  ${unused.join('\n  ')}`);
}
if (important > IMPORTANT_CEILING) {
  failed = true;
  console.error(`!important declarations: ${important}, over the ceiling of ${IMPORTANT_CEILING}. Use a more specific selector instead.`);
}
if (!failed) console.log(`CSS: no unused classes; ${important} !important declarations (ceiling ${IMPORTANT_CEILING}).`);
process.exit(failed ? 1 : 0);

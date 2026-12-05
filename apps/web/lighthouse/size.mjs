// Fails when the JavaScript needed to start the app shell exceeds the budget.
//
//   node lighthouse/size.mjs [--dir dist] [--page app/index.html] [--budget-kb 150] [--exclude CanvasEditor]
//
// The shell is the page's entry modules (React island component and renderer, page scripts, preloads) plus
// everything they import statically. Dynamic imports (the workspace route, the editor, the collaboration
// client) are lazy and therefore not counted; `--exclude` additionally drops any chunk whose file name
// matches, in case the editor is ever imported statically. Sizes are gzip level 9.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const option = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);

const dist = resolve(root, option('--dir', 'dist'));
const page = option('--page', 'app/index.html');
const budget = Number(option('--budget-kb', '150')) * 1024;
const exclude = new RegExp(option('--exclude', 'CanvasEditor'));

const htmlPath = join(dist, page);
if (!existsSync(htmlPath)) {
  console.error(`size: ${htmlPath} not found. Run "astro build" first.`);
  process.exit(2);
}

const html = readFileSync(htmlPath, 'utf8');
const entries = new Set();
for (const m of html.matchAll(/(?:component-url|renderer-url|href|src)="(\/[^"]+\.js)"/g)) entries.add(m[1]);
if (entries.size === 0) {
  console.error(`size: no JavaScript entry found in ${page}`);
  process.exit(2);
}

const seen = new Map(); // absolute file -> gzip bytes
const skipped = [];
function visit(file) {
  if (seen.has(file)) return;
  if (exclude.test(file)) return void skipped.push(file);
  const code = readFileSync(file, 'utf8');
  seen.set(file, gzipSync(code, { level: 9 }).length);
  const specifiers = [...code.matchAll(/\bfrom\s*["'](\.{1,2}\/[^"']+\.js)["']/g), ...code.matchAll(/\bimport\s*["'](\.{1,2}\/[^"']+\.js)["']/g)];
  for (const m of specifiers) visit(resolve(dirname(file), m[1]));
}
for (const url of entries) visit(join(dist, url));

const rows = [...seen].sort((a, b) => b[1] - a[1]);
const total = rows.reduce((sum, [, bytes]) => sum + bytes, 0);
const kb = (n) => `${(n / 1024).toFixed(1)} KB`;
for (const [file, bytes] of rows) console.log(`${kb(bytes).padStart(9)}  ${relative(dist, file)}`);
if (skipped.length) console.log(`excluded: ${skipped.map((f) => relative(dist, f)).join(', ')}`);
console.log(`${kb(total).padStart(9)}  TOTAL gzip for /${page.replace(/index\.html$/, '')} (budget ${kb(budget)})`);

if (total > budget) {
  console.error(`size: over budget by ${kb(total - budget)}`);
  process.exit(1);
}
console.log('size: within budget');

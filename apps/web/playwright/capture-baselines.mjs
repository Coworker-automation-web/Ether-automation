// Captures the visual baselines from the original prototype at 1440 px:
//   playwright/baselines/landing-1440.png    <- prototype/index.html
//   playwright/baselines/workspace-1440.png  <- prototype/workspace.html
// Run `pnpm test:e2e:baselines` only when the prototype or the agreed design changes, and commit the PNGs.
//
// The prototype is rendered with the same self-hosted fonts the app uses (its Google Fonts @import is
// replaced), and with the deliberate differences from the app neutralised:
//   - hero stock photos (removed from the app) are hidden,
//   - the settings modal and toasts (open or animated in the prototype) are hidden,
//   - the "Generate Image" tool pill (dropped from the app) is removed.
import { chromium } from '@playwright/test';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const web = resolve(here, '..');
const prototype = resolve(web, '../../prototype');
const require = createRequire(import.meta.url);

const fontFile = (pkg, name) => join(dirname(require.resolve(`${pkg}/package.json`)), 'files', name);
const FONTS = {
  'playfair-display-latin-wght-normal.woff2': fontFile('@fontsource-variable/playfair-display', 'playfair-display-latin-wght-normal.woff2'),
  'playfair-display-latin-wght-italic.woff2': fontFile('@fontsource-variable/playfair-display', 'playfair-display-latin-wght-italic.woff2'),
  'plus-jakarta-sans-latin-wght-normal.woff2': fontFile('@fontsource-variable/plus-jakarta-sans', 'plus-jakarta-sans-latin-wght-normal.woff2'),
};

const face = (family, style, weight, file) => `
@font-face{font-family:'${family}';font-style:${style};font-display:swap;font-weight:${weight};src:url('fonts/${file}') format('woff2');}`;
const FONT_CSS =
  face('Playfair Display', 'normal', '400 900', 'playfair-display-latin-wght-normal.woff2') +
  face('Playfair Display', 'italic', '400 900', 'playfair-display-latin-wght-italic.woff2') +
  face('Plus Jakarta Sans', 'normal', '200 800', 'plus-jakarta-sans-latin-wght-normal.woff2');
const OVERRIDES = `
img{visibility:hidden}
#settingsModal{display:none!important}
.ether-toast-container{display:none!important}`;

const work = mkdtempSync(join(tmpdir(), 'ether-baseline-'));
try {
  mkdirSync(join(work, 'fonts'));
  for (const [name, src] of Object.entries(FONTS)) cpSync(src, join(work, 'fonts', name));

  const css = readFileSync(join(prototype, 'styles.css'), 'utf8');
  const withoutImport = css.replace(/@import url\('https:\/\/fonts\.googleapis\.com[^']*'\);/, '');
  if (withoutImport === css) throw new Error('Google Fonts @import not found in prototype/styles.css');
  writeFileSync(join(work, 'styles.css'), FONT_CSS + withoutImport + OVERRIDES);

  writeFileSync(join(work, 'index.html'), readFileSync(join(prototype, 'index.html'), 'utf8'));
  const workspace = readFileSync(join(prototype, 'workspace.html'), 'utf8');
  const withoutImagePill = workspace.replace(/\s*<button class="btn-outline" data-tool="image">[\s\S]*?<\/button>/, '');
  if (withoutImagePill === workspace) throw new Error('"Generate Image" pill not found in prototype/workspace.html');
  writeFileSync(join(work, 'workspace.html'), withoutImagePill);

  const server = createServer((req, res) => {
    const name = (req.url ?? '/').split('?')[0].replace(/^\//, '') || 'index.html';
    try {
      const body = readFileSync(join(work, name));
      const types = { '.html': 'text/html', '.css': 'text/css', '.woff2': 'font/woff2' };
      res.writeHead(200, { 'content-type': types[extname(name)] ?? 'application/octet-stream' }).end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const origin = `http://127.0.0.1:${server.address().port}`;

  mkdirSync(join(here, 'baselines'), { recursive: true });
  const browser = await chromium.launch();
  for (const [page, out] of [['index.html', 'landing-1440.png'], ['workspace.html', 'workspace-1440.png']]) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
    const tab = await context.newPage();
    await tab.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort()); // no network beyond the local server
    await tab.goto(`${origin}/${page}`, { waitUntil: 'load' });
    await tab.evaluate(() => document.fonts.ready);
    await tab.screenshot({ path: join(here, 'baselines', out), fullPage: true, animations: 'disabled' });
    await context.close();
    console.log(`wrote playwright/baselines/${out}`);
  }
  await browser.close();
  server.close();
} finally {
  rmSync(work, { recursive: true, force: true });
}

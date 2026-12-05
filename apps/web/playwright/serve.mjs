// Static server for the e2e and Lighthouse runs. Serves a built directory with gzip and the same
// single-page-application fallback production needs (unknown /app/* URLs answer with /app/index.html).
//
//   node playwright/serve.mjs --e2e [--port 4330]   build with mocks + dev pages into dist-e2e, then serve it
//   node playwright/serve.mjs --dir dist [--port 4331]   serve an existing build
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);

const e2e = flag('--e2e');
const dir = resolve(root, e2e ? 'dist-e2e' : option('--dir', 'dist'));
const port = Number(option('--port', e2e ? '4330' : '4331'));

if (e2e) {
  // Production build with the mock API (so /app works without the edge) and the dev-only pages enabled.
  const build = spawnSync('pnpm', ['exec', 'astro', 'build', '--outDir', 'dist-e2e'], {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, PUBLIC_API_MOCK: '1', PUBLIC_E2E_PAGES: '1' },
  });
  if (build.status !== 0) process.exit(build.status ?? 1);
}
if (!existsSync(dir)) {
  console.error(`serve: ${dir} does not exist. Run the build first.`);
  process.exit(1);
}

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.json': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
};
const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.svg', '.json', '.txt']);

function resolveFile(urlPath) {
  const clean = normalize(decodeURIComponent(urlPath)).replace(/^([/\\])+/, '');
  const target = resolve(dir, clean);
  if (target !== dir && !target.startsWith(dir + sep)) return null;
  for (const candidate of [target, join(target, 'index.html'), `${target}.html`]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

createServer((req, res) => {
  const { pathname } = new URL(req.url ?? '/', 'http://localhost');
  let file = resolveFile(pathname);
  let status = 200;
  if (!file && pathname.startsWith('/app/')) file = resolveFile('/app');
  if (!file) {
    file = resolveFile('/404');
    status = 404;
  }
  if (!file) {
    res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
    return;
  }
  const ext = extname(file);
  const headers = {
    'content-type': TYPES[ext] ?? 'application/octet-stream',
    'cache-control': file.includes(`${sep}_astro${sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache',
  };
  let body = readFileSync(file);
  if (COMPRESSIBLE.has(ext) && /\bgzip\b/.test(req.headers['accept-encoding'] ?? '')) {
    body = gzipSync(body);
    headers['content-encoding'] = 'gzip';
    headers['vary'] = 'Accept-Encoding';
  }
  headers['content-length'] = body.length;
  res.writeHead(status, headers).end(req.method === 'HEAD' ? undefined : body);
}).listen(port, () => console.log(`serving ${dir} on http://localhost:${port}`));

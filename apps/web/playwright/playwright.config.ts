import { defineConfig, devices } from '@playwright/test';
import { fileURLToPath } from 'node:url';

const serve = fileURLToPath(new URL('./serve.mjs', import.meta.url));
const webRoot = fileURLToPath(new URL('..', import.meta.url));

const PORT = 4330;

export default defineConfig({
  testDir: './tests',
  outputDir: './results',
  reporter: [['list'], ['html', { outputFolder: './report', open: 'never' }]],
  // Baselines are captured from the prototype (see capture-baselines.mjs), so they are not per-platform.
  snapshotPathTemplate: '{testDir}/../baselines/{arg}{ext}',
  fullyParallel: true,
  forbidOnly: !!process.env['CI'],
  retries: process.env['CI'] ? 1 : 0,
  use: {
    baseURL: `http://localhost:${PORT}`,
    reducedMotion: 'reduce',
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], deviceScaleFactor: 1 } }],
  webServer: {
    // Production build with the mock API and the dev pages, then a static server with the /app fallback.
    command: `node "${serve}" --e2e --port ${PORT}`,
    cwd: webRoot,
    url: `http://localhost:${PORT}/login/`,
    reuseExistingServer: !process.env['CI'],
    timeout: 240_000,
  },
});

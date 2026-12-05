// Lighthouse CI: runs against the production build in dist/ (default mobile emulation and throttling).
//   landing  LCP <= 2.5 s, CLS <= 0.1, performance >= 95, accessibility >= 95
//   login    performance >= 95, accessibility >= 95
// Usage: pnpm test:lh   (builds first). Reports are written to .lighthouseci/.
const { chromium } = require('@playwright/test');

const PORT = 4331;
const categories = {
  'categories:performance': ['error', { minScore: 0.95 }],
  'categories:accessibility': ['error', { minScore: 0.95 }],
};

module.exports = {
  ci: {
    collect: {
      // Static server with gzip and the /app fallback, so transfer sizes match a real host.
      startServerCommand: `node playwright/serve.mjs --dir dist --port ${PORT}`,
      startServerReadyPattern: 'serving',
      url: [`http://localhost:${PORT}/`, `http://localhost:${PORT}/login/`],
      numberOfRuns: 3,
      settings: {
        // Same Chromium the Playwright tests use; override with CHROME_PATH.
        chromePath: process.env.CHROME_PATH || chromium.executablePath(),
        chromeFlags: '--no-sandbox --headless=new',
      },
    },
    assert: {
      assertMatrix: [
        {
          matchingUrlPattern: '.*:\\d+/$',
          assertions: {
            ...categories,
            'largest-contentful-paint': ['error', { maxNumericValue: 2500, aggregationMethod: 'median' }],
            'cumulative-layout-shift': ['error', { maxNumericValue: 0.1, aggregationMethod: 'median' }],
          },
        },
        { matchingUrlPattern: '.*/login/$', assertions: categories },
      ],
    },
    upload: { target: 'filesystem', outputDir: '.lighthouseci' },
  },
};

import type { Page } from '@playwright/test';

export const PUBLIC_ROUTES = ['/', '/login/'];
export const APP_ROUTES = ['/app', '/app/orgs', '/app/projects', '/app/files', '/app/ai/gemini', '/app/ai/claude'];
/** Dev-only pages; present in the e2e build only (PUBLIC_E2E_PAGES=1). */
export const DEV_ROUTES = ['/dev/components', '/dev/workspace'];
/** Routes covered by the axe test. */
export const ALL_ROUTES = [...PUBLIC_ROUTES, ...APP_ROUTES, ...DEV_ROUTES];

/** Opens a route and waits until fonts are loaded and every React island has rendered. */
export async function gotoReady(page: Page, path: string): Promise<void> {
  await page.goto(path, { waitUntil: 'networkidle' });
  await page.waitForFunction(() =>
    [...document.querySelectorAll('astro-island')].every((island) => island.childElementCount > 0),
  );
  await page.evaluate(() => document.fonts.ready);
}

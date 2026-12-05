import { expect, test } from '@playwright/test';
import { gotoReady } from '../routes';

// Baselines come from the prototype (playwright/capture-baselines.mjs), not from the app itself.
const MAX_DIFF = { maxDiffPixelRatio: 0.005 };

test.use({ viewport: { width: 1440, height: 900 } });

test('landing page matches prototype/index.html at 1440 px', async ({ page }) => {
  await gotoReady(page, '/');
  await expect(page).toHaveScreenshot('landing-1440.png', { fullPage: true, animations: 'disabled', ...MAX_DIFF });
});

// The dev workspace screen composes AppShell, ToolPills, BottomBar and HistoryShell like workspace.html.
test('workspace shell matches prototype/workspace.html at 1440 px', async ({ page }) => {
  await gotoReady(page, '/dev/workspace');
  await expect(page).toHaveScreenshot('workspace-1440.png', { fullPage: true, animations: 'disabled', ...MAX_DIFF });
});

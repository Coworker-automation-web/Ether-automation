import { expect, test } from '@playwright/test';
import { APP_ROUTES, gotoReady, PUBLIC_ROUTES } from '../routes';

for (const width of [390, 768]) {
  test.describe(`${width} px`, () => {
    test.use({ viewport: { width, height: 844 } });

    for (const path of [...PUBLIC_ROUTES, ...APP_ROUTES]) {
      test(`${path} has no horizontal overflow`, async ({ page }) => {
        await gotoReady(page, path);
        const { scrollWidth, innerWidth } = await page.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
        }));
        expect(scrollWidth).toBeLessThanOrEqual(innerWidth);
      });
    }
  });
}

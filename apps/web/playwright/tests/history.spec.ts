import { expect, test } from '@playwright/test';
import { gotoReady } from '../routes';

test.use({ viewport: { width: 1440, height: 900 } });

test('restore: the safety snapshot is listed and selected, and the toast says where the old version went', async ({ page }) => {
  await gotoReady(page, '/app/o/org-demo/w/ws-public-demo');
  const history = page.getByRole('complementary', { name: 'Version history' });
  const items = history.locator('button[data-kind]');
  await expect(items.first()).toBeVisible();
  const before = await items.count();

  // Choose an older version and restore it.
  await items.nth(1).click();
  await history.getByRole('button', { name: 'Restore this version' }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Restore', exact: true }).click();

  await expect(page.getByText(/Your previous version was saved as "Before restore"/)).toBeVisible();
  await expect(dialog).toBeHidden();

  // One more version in the list, the new one is the "Before restore" snapshot, and it is the selected one.
  await expect(items).toHaveCount(before + 1);
  await expect(history.locator('button[data-kind="pre_restore"][aria-current="true"]')).toHaveCount(1);
  await expect(history.getByRole('heading', { name: /^Before restor/, level: 3 })).toBeVisible();
  await expect(history.getByText(/^Before restore • /).first()).toBeVisible();
  // Focus is back on the list, not lost.
  await expect(history.locator('button[aria-current="true"]')).toBeFocused();
});

test('a viewer can read history but is not offered restore', async ({ page }) => {
  await gotoReady(page, '/app/o/org-demo/w/ws-public-demo?mockRole=viewer');
  const history = page.getByRole('complementary', { name: 'Version history' });
  await history.locator('button[data-kind]').first().click();
  await expect(history.getByRole('button', { name: 'Restore this version' })).toHaveCount(0);
  await expect(history.getByText("Your role can't restore versions.")).toBeVisible();
});

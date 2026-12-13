import { expect, test, type Page } from '@playwright/test';
import { gotoReady } from '../routes';

test.use({ viewport: { width: 1440, height: 900 } });

type Stop = { role: string; name: string; focusVisible: boolean };

/** Accessible role and name of the focused element, and whether it shows a focus indicator. */
async function focused(page: Page): Promise<Stop> {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body) return { role: 'body', name: '', focusVisible: false };
    const style = getComputedStyle(el);
    const ring =
      (style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0) || style.boxShadow !== 'none';
    const explicit = el.getAttribute('role');
    const tag = el.tagName.toLowerCase();
    const role = explicit ?? (tag === 'a' ? 'link' : tag === 'input' ? 'textbox' : tag);
    const name =
      el.getAttribute('aria-label') ?? (el.textContent ?? '').replace(/\s+/g, ' ').trim() ?? '';
    return { role, name, focusVisible: el.matches(':focus-visible') && ring };
  });
}

/** Presses Tab until a stop satisfies `match`; returns every stop visited. */
async function tabUntil(page: Page, match: (s: Stop) => boolean, max = 80): Promise<Stop[]> {
  const visited: Stop[] = [];
  for (let i = 0; i < max; i++) {
    await page.keyboard.press('Tab');
    const stop = await focused(page);
    visited.push(stop);
    if (match(stop)) return visited;
  }
  throw new Error(`Not reached with Tab in ${max} presses. Visited: ${visited.map((s) => `${s.role}:${s.name}`).join(' | ')}`);
}

test('landing: Tab reaches the nav links and the call to action, with a visible focus ring', async ({ page }) => {
  await gotoReady(page, '/');
  const home = await tabUntil(page, (s) => s.role === 'link' && /home/i.test(s.name));
  expect(home.at(-1)?.focusVisible).toBe(true);
  await tabUntil(page, (s) => s.role === 'link' && /workspaces/i.test(s.name));
  const cta = await tabUntil(page, (s) => /get started/i.test(s.name));
  expect(cta.at(-1)?.focusVisible).toBe(true);
});

test('app shell: Tab reaches the sidebar nav, search, notifications and account', async ({ page }) => {
  await gotoReady(page, '/app');
  await tabUntil(page, (s) => s.role === 'link' && /workspaces/i.test(s.name));
  await tabUntil(page, (s) => s.role === 'textbox' && /search/i.test(s.name));
  await tabUntil(page, (s) => s.role === 'button' && /notifications/i.test(s.name));
  const account = await tabUntil(page, (s) => s.role === 'button' && /account/i.test(s.name));
  expect(account.at(-1)?.focusVisible).toBe(true);
});

test('workspace: Tab reaches the tool pills, the More menu, the agent menu and the history tabs', async ({ page }) => {
  await gotoReady(page, '/dev/workspace');

  await tabUntil(page, (s) => s.role === 'button' && s.name === 'Write');

  // "More" menu: Enter opens it, Arrow keys move, Escape closes and focus returns to the trigger.
  await tabUntil(page, (s) => s.role === 'button' && s.name.startsWith('More'));
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menu')).toBeVisible();
  await expect(page.locator('[role=menuitem]:focus')).toHaveCount(1); // Radix moves focus into the menu
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toBeHidden();
  expect((await focused(page)).name).toMatch(/^More/);

  // Agent menu: radio items, Enter selects, focus returns to the trigger.
  await tabUntil(page, (s) => s.role === 'button' && /^Agent:/.test(s.name));
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menuitemradio')).toHaveCount(4);
  await expect(page.locator('[role=menuitemradio]:focus')).toHaveCount(1);
  await page.keyboard.press('ArrowDown');
  // Wait for the arrow key to land before selecting; Enter on a stale focus would pick another agent.
  await expect(page.getByRole('menuitemradio', { name: /Fast Agent/ })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: /^Agent: Fast Agent/ })).toBeFocused();

  // History filter tabs.
  await tabUntil(page, (s) => s.role === 'button' && s.name === 'All');
  await tabUntil(page, (s) => s.role === 'button' && s.name === 'Recent');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Recent' })).toHaveAttribute('aria-pressed', 'true');
});

test.describe('small screens', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('menu button opens the navigation drawer, Escape closes it and returns focus', async ({ page }) => {
    await gotoReady(page, '/dev/workspace');
    await tabUntil(page, (s) => s.role === 'button' && s.name === 'Open menu');
    await page.keyboard.press('Enter');
    const drawer = page.getByRole('dialog', { name: 'Navigation menu' });
    await expect(drawer).toBeVisible();
    await tabUntil(page, (s) => s.role === 'link' && /workspace/i.test(s.name));
    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
    await expect(page.getByRole('button', { name: 'Open menu' })).toBeFocused();
  });

  test('History button opens the bottom sheet, Escape closes it and returns focus', async ({ page }) => {
    await gotoReady(page, '/dev/workspace');
    await tabUntil(page, (s) => s.role === 'button' && s.name === 'History');
    await page.keyboard.press('Enter');
    const sheet = page.getByRole('dialog', { name: 'Active History' });
    await expect(sheet).toBeVisible();
    await tabUntil(page, (s) => s.role === 'button' && s.name === 'Recent');
    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();
    await expect(page.getByRole('button', { name: 'History', exact: true })).toBeFocused();
  });
});

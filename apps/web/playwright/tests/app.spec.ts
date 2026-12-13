import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { gotoReady } from '../routes';

// The mock API (PUBLIC_API_MOCK=1) signs in a demo Admin of "Ether Demo". These are the keys it accepts (lib/fake/orgs.ts).
const MEMBER_KEY = 'ETH-MEMB-ER00-0000-0000-0000';
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];

test.use({ viewport: { width: 1440, height: 900 } });

async function axeViolations(page: Page) {
  const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  return violations.map((v) => ({ rule: v.id, help: v.help, targets: v.nodes.slice(0, 5).map((n) => n.target.join(' ')) }));
}

test.describe('home', () => {
  test('lists organisations and personal workspaces', async ({ page }) => {
    await gotoReady(page, '/app');
    await expect(page.getByRole('heading', { name: 'Your workspaces', level: 1 })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Organisations' })).toBeVisible();
    await expect(page.getByText('Ether Demo')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Personal workspaces' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Open workspace' })).toHaveAttribute('href', '/app/o/org-demo/w/ws-public-demo');
  });

  test('has no accessibility violations, with a dialog open as well', async ({ page }) => {
    await gotoReady(page, '/app');
    await expect(page.getByRole('heading', { name: 'Your workspaces' })).toBeVisible();
    await expect(page.getByText('Ether Demo')).toBeVisible();
    expect(await axeViolations(page)).toEqual([]);
    await page.getByRole('button', { name: 'Join with a key' }).click();
    await expect(page.getByRole('dialog', { name: 'Join an organisation' })).toBeVisible();
    expect(await axeViolations(page)).toEqual([]);
  });

  test('join: a malformed key is refused with the key_invalid copy and nothing is sent', async ({ page }) => {
    const requests: string[] = [];
    page.on('request', (r) => requests.push(r.url()));
    await gotoReady(page, '/app');
    await page.getByRole('button', { name: 'Join with a key' }).click();
    await page.getByLabel('Role key').fill('not a key');
    await page.getByRole('button', { name: 'Join', exact: true }).click();
    await expect(page.getByRole('alert').filter({ hasText: "isn't valid" })).toBeVisible();
    expect(requests.filter((u) => u.includes('/api/orgs/join'))).toEqual([]);
  });

  test('join: a valid key joins and opens that organisation, shown with its own copy for each failure', async ({ page }) => {
    await gotoReady(page, '/app');
    await page.getByRole('button', { name: 'Join with a key' }).click();
    // Expired key: server says key_expired.
    await page.getByLabel('Role key').fill('ETH-EXPR-0000-0000-0000-0000');
    await page.getByRole('button', { name: 'Join', exact: true }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'expired' })).toBeVisible();
    // A good key (typed lower case with spaces: it is normalised).
    await page.getByLabel('Role key').fill(` ${MEMBER_KEY.toLowerCase()} `);
    await page.getByRole('button', { name: 'Join', exact: true }).click();
    await expect(page).toHaveURL(/\/app\/o\/org-guild\/w\//);
  });

  test('creates a personal workspace and opens it', async ({ page }) => {
    await gotoReady(page, '/app');
    await page.getByRole('button', { name: 'New workspace' }).click();
    await page.getByLabel('Workspace name').fill('Launch notes');
    await page.getByRole('button', { name: 'Create workspace' }).click();
    await expect(page).toHaveURL(/\/app\/w\//);
    await expect(page.getByRole('heading', { name: 'What would you like to create?' })).toBeVisible();
  });
});

test.describe('organisation settings', () => {
  test('an Admin sees members, role keys and the AI key, with controls', async ({ page }) => {
    await gotoReady(page, '/app/o/org-demo/settings');
    await expect(page.getByRole('heading', { name: 'Ether Demo', level: 1 })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Members' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Role keys' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'AI key' })).toBeVisible();
    await expect(page.getByLabel('Role for Meera Iyer')).toBeVisible();
    // The Admin's own row has no controls.
    await expect(page.getByText('(you)')).toBeVisible();
  });

  test('has no accessibility violations', async ({ page }) => {
    await gotoReady(page, '/app/o/org-demo/settings');
    await expect(page.getByRole('heading', { name: 'Role keys' })).toBeVisible();
    await expect(page.getByText('Meera Iyer')).toBeVisible();
    expect(await axeViolations(page)).toEqual([]);
  });

  test('a viewer sees the members and nothing to change', async ({ page }) => {
    await gotoReady(page, '/app/o/org-demo/settings?mockRole=viewer');
    await expect(page.getByText('Meera Iyer')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Role keys' })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'AI key' })).toHaveCount(0);
    await expect(page.getByRole('combobox')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Remove' })).toHaveCount(0);
  });

  test('a minted key is shown once, then only its metadata is listed', async ({ page }) => {
    await gotoReady(page, '/app/o/org-demo/settings');
    await page.getByRole('button', { name: 'Create key' }).click();
    await page.getByLabel('Label (optional)').fill('Spring interns');
    await page.getByRole('button', { name: 'Create key' }).last().click();

    const shown = page.getByTestId('minted-key');
    await expect(shown).toHaveText(/^ETH(-[0-9A-Z]{4}){5}$/);
    await expect(page.getByText("shown only once")).toBeVisible();
    const key = (await shown.textContent()) ?? '';
    expect(await axeViolations(page)).toEqual([]);

    await page.getByRole('button', { name: 'Done' }).click();
    await expect(shown).toHaveCount(0);
    await expect(page.getByText('Spring interns')).toBeVisible();
    // Gone from the page, from storage and from the document.
    expect(await page.content()).not.toContain(key);
    const stored = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]));
    expect(stored).not.toContain(key);
  });

  test('removing a member asks first and says what happens', async ({ page }) => {
    await gotoReady(page, '/app/o/org-demo/settings');
    const row = page.getByRole('listitem').filter({ hasText: 'Dev Patel' });
    await row.getByRole('button', { name: 'Remove' }).click();
    const dialog = page.getByRole('alertdialog', { name: /Remove Dev Patel\?/ });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await dialog.getByRole('button', { name: 'Remove' }).click();
    await expect(page.getByText('Dev Patel')).toHaveCount(0);
  });

  test('an unknown organisation reads as "no access"', async ({ page }) => {
    await gotoReady(page, '/app/o/someone-elses-org/settings');
    await expect(page.getByText("couldn't find that organisation, or you don't have access")).toBeVisible();
  });
});

test.describe('account menu', () => {
  test('opens with the keyboard, shows who is signed in and signs out to /login', async ({ page }) => {
    await gotoReady(page, '/app');
    const trigger = page.getByRole('button', { name: /^Account/ });
    await trigger.focus();
    await page.keyboard.press('Enter');
    const menu = page.getByRole('menu');
    await expect(menu).toBeVisible();
    await expect(menu.getByText(/@/)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(page.getByRole('button', { name: /^Account/ })).toBeFocused();

    await page.getByRole('button', { name: /^Account/ }).click();
    await page.getByRole('menuitem', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/\/login\/?$/);
  });
});

test.describe('workspace route', () => {
  test('an unknown workspace id in a known organisation reads as "no access"', async ({ page }) => {
    await gotoReady(page, '/app/o/org-demo/w/not-the-public-workspace');
    await expect(page.getByText("couldn't find that workspace, or you don't have access")).toBeVisible();
  });

  test("somebody else's personal workspace reads as \"no access\"", async ({ page }) => {
    await gotoReady(page, '/app/w/not-mine');
    await expect(page.getByText("couldn't find that workspace, or you don't have access")).toBeVisible();
  });
});

test.describe('login page', () => {
  test('shows why sign-in failed, never echoing the query, and carries next to the sign-in link', async ({ page }) => {
    await gotoReady(page, '/login/?error=access_denied&next=%2Fapp%2Fo%2Fx');
    await expect(page.getByRole('alert')).toContainText('Sign-in was cancelled');
    await expect(page.getByRole('link', { name: 'Continue with Google' })).toHaveAttribute(
      'href',
      '/api/auth/google?next=%2Fapp%2Fo%2Fx',
    );

    await gotoReady(page, '/login/?error=%3Cimg%20src%3Dx%3E&next=%2F%2Fevil.example');
    await expect(page.getByRole('alert')).toHaveText("We couldn't sign you in. Please try again.");
    await expect(page.locator('img[src="x"]')).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Continue with Google' })).toHaveAttribute('href', '/api/auth/google');
  });

  test('has no error shown by default', async ({ page }) => {
    await gotoReady(page, '/login/');
    await expect(page.getByRole('alert')).toBeHidden();
  });
});

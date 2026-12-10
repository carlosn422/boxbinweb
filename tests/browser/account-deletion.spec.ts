import { test, expect } from '@playwright/test';
import { setup, owner, en } from './records-fixture';

for (const width of [390, 1280]) test(`deletion needs confirmation, preserves account on failure and fits ${width}px`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 844 });
  await setup(page);
  const user = { id: owner, email: 'inventory@example.test', app_metadata: { provider: 'email' }, identities: [], aud: 'authenticated', role: 'authenticated' };
  await page.route('**/auth/v1/token?grant_type=password', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ user, access_token: 'test.test.test', refresh_token: 'test', expires_in: 3600, token_type: 'bearer' }) }));
  let deletes = 0;
  await page.route('**/functions/v1/boxbin-delete-account', async route => {
    const body = route.request().postDataJSON();
    if (body.operation === 'delete') {
      deletes++;
      expect(body.confirm).toBe('DELETE');
      expect(body).not.toHaveProperty('actor');
      return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ code: 'ACCOUNT_TRANSACTION_FAILED' }) });
    }
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ status: 'not_found' }) });
  });
  await page.goto('/delete-account');
  const remove = page.getByRole('button', { name: en.accountDeletion.title, exact: true });
  await expect(remove).toBeDisabled();
  await page.getByLabel(en.emailAuth.password, { exact: true }).fill('Test-only-password1!');
  await expect(remove).toBeDisabled();
  await page.getByRole('checkbox').check();
  await remove.click();
  await expect(page.getByRole('alert')).toHaveText(en.accountDeletion.errors.ACCOUNT_TRANSACTION_FAILED);
  expect(deletes).toBe(1);
  await expect(page).toHaveURL(/\/delete-account$/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('delete-account.png'), fullPage: true });
});

test('receipt status works without login and never claims pending external cleanup is complete', async ({ page }) => {
  await setup(page, { seedSession: false });
  await page.route('**/functions/v1/boxbin-delete-account', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ receipt: '33333333-3333-4333-8333-333333333333', status: 'cleanup_pending' }) }));
  await page.goto('/delete-account#receipt=33333333-3333-4333-8333-333333333333');
  await expect(page.getByRole('status').filter({ hasText: en.accountDeletion.cleanup_pending })).toBeVisible();
  await expect(page.getByText(en.accountDeletion.completed, { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: en.accountDeletion.title, exact: true })).toHaveCount(0);
});

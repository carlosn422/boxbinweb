import { test, expect, type Page } from '@playwright/test';
import { setup, owner, en } from './records-fixture';

const user = { id: owner, email: 'review@example.test', aud: 'authenticated', role: 'authenticated', app_metadata: { provider: 'email' }, user_metadata: {}, created_at: '2026-12-09T12:00:00Z' };
function session() {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const access_token = `${Buffer.from('{}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: owner, role: 'authenticated', exp })).toString('base64url')}.test`;
  return { access_token, refresh_token: 'fixture-refresh', expires_in: 3600, expires_at: exp, token_type: 'bearer', user };
}
async function loginPage(page: Page) {
  await setup(page, { seedSession: false });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/login');
  await page.getByRole('button', { name: en.emailAuth.continue, exact: true }).click();
}

test('email login shows safe errors then opens the existing account with its Free entitlement', async ({ page }) => {
  await loginPage(page);
  let accepted = false;
  await page.route('**/auth/v1/token?grant_type=password', async route => {
    expect(route.request().postDataJSON()).toMatchObject({ email: user.email, password: 'test-only-password' });
    await route.fulfill({ status: accepted ? 200 : 400, contentType: 'application/json', body: JSON.stringify(accepted ? session() : { error_code: 'invalid_credentials', msg: 'Invalid login credentials' }) });
  });
  await page.route('**/rest/v1/subscriptions*', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify([{ id: 'free-row', userId: owner, status: 'active', planId: 'free' }]) }));
  await page.getByLabel(en.emailAuth.email, { exact: true }).fill(` ${user.email} `);
  await page.getByLabel(en.emailAuth.password, { exact: true }).fill('test-only-password');
  await page.getByRole('button', { name: en.emailAuth.signIn, exact: true }).click();
  await expect(page.getByRole('alert')).toHaveText(en.emailAuth.invalidCredentials);
  accepted = true;
  await page.getByRole('button', { name: en.emailAuth.signIn, exact: true }).click();
  await expect(page).toHaveURL(/\/home$/, { timeout: 15000 });
});

for (const width of [390, 1280]) test(`email form retains the brand and fits ${width}px`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 844 });
  await loginPage(page);
  await page.getByLabel(en.emailAuth.email, { exact: true }).fill(user.email);
  await page.getByLabel(en.emailAuth.password, { exact: true }).fill('test-only-password');
  await expect(page.getByLabel(en.emailAuth.password, { exact: true })).toHaveAttribute('type', 'password');
  await page.getByRole('button', { name: en.emailAuth.showPassword }).click();
  await expect(page.getByLabel(en.emailAuth.password, { exact: true })).toHaveAttribute('type', 'text');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('email-login.png'), fullPage: true });
  await page.getByRole('button', { name: en.emailAuth.otherMethods }).click();
  await expect(page.getByRole('button', { name: en.auth.continueWithGoogle })).toBeVisible();
  await expect(page.getByRole('button', { name: en.auth.continueWithApple })).toBeVisible();
  await page.screenshot({ path: info.outputPath('social-login-first.png'), fullPage: true });
});

test('signup tolerates confirmation settings and password recovery uses the BoxBin web route', async ({ page }) => {
  await loginPage(page);
  await page.route('**/auth/v1/signup*', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ...user, identities: [] }) }));
  await page.getByRole('button', { name: en.emailAuth.createHint }).click();
  await page.getByLabel(en.emailAuth.fullName, { exact: true }).fill('Review User');
  await page.getByLabel(en.emailAuth.email, { exact: true }).fill(user.email);
  await page.getByLabel(en.emailAuth.password, { exact: true }).fill('test-only-password');
  await page.getByLabel(en.emailAuth.password, { exact: true }).fill('Test-Only-Password1!');
  await page.getByRole('button', { name: en.emailAuth.signUp, exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: en.emailAuth.confirmation })).toBeVisible();
  await expect(page).toHaveURL(/\/login$/);
  await page.getByRole('button', { name: en.emailAuth.back }).click();
  await expect(page.getByLabel(en.emailAuth.password, { exact: true })).toHaveValue('');
  await page.getByRole('button', { name: en.emailAuth.forgot }).click();
  await page.route('**/auth/v1/recover*', async route => {
    expect(new URL(route.request().url()).searchParams.get('redirect_to')).toBe('http://127.0.0.1:4179/reset-password');
    expect(route.request().postDataJSON().email).toBe(user.email);
    await route.fulfill({ contentType: 'application/json', body: '{}' });
  });
  await page.getByRole('button', { name: en.emailAuth.sendReset }).click();
  await expect(page.getByRole('status').filter({ hasText: en.emailAuth.recoverySent })).toBeVisible();
});

test('recovery validates its session, rejects mismatch and saves the new password', async ({ page }) => {
  await setup(page, { seedSession: false });
  let updates = 0;
  await page.route('**/auth/v1/user', async route => {
    if (route.request().method() === 'PUT') { updates++; expect(route.request().postDataJSON().password).toBe('New-Test-Password1!'); }
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify(user) });
  });
  const hash = new URLSearchParams({ access_token: session().access_token, refresh_token: 'fixture-refresh', expires_in: '3600', token_type: 'bearer', type: 'recovery' });
  await page.goto(`/reset-password#${hash}`);
  await page.getByLabel(en.emailAuth.newPassword, { exact: true }).fill('New-Test-Password1!');
  await page.getByLabel(en.emailAuth.confirmPassword, { exact: true }).fill('different-password');
  await page.getByRole('button', { name: en.emailAuth.savePassword }).click();
  await expect(page.getByRole('alert')).toHaveText(en.emailAuth.mismatch);
  expect(updates).toBe(0);
  await page.getByLabel(en.emailAuth.confirmPassword, { exact: true }).fill('New-Test-Password1!');
  await page.getByRole('button', { name: en.emailAuth.savePassword }).click();
  await expect(page.getByRole('status')).toHaveText(en.emailAuth.resetSuccess);
  expect(updates).toBe(1);
  expect(new URL(page.url()).hash).toBe('');
});

test('simple signup stores name and optional phone and enters immediately without email confirmation', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await loginPage(page);
  let signups = 0;
  await page.route('**/auth/v1/signup*', async route => {
    signups++;
    expect(route.request().postDataJSON()).toMatchObject({ email: user.email, password: 'Test-Only-Password1!', data: { full_name: 'Review User', displayName: 'Review User', contact_phone: '+1 (202) 555-0123' } });
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify(session()) });
  });
  await page.route('**/rest/v1/subscriptions*', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify([{ id: 'free-row', userId: owner, status: 'active', planId: 'free' }]) }));
  await page.getByRole('button', { name: en.emailAuth.createHint }).click();
  await page.getByLabel(en.emailAuth.fullName).fill('Review User');
  await page.getByLabel(en.emailAuth.email, { exact: true }).fill(user.email);
  await page.getByLabel(en.emailAuth.phone).fill('+1 (202) 555-0123');
  await page.getByLabel(en.emailAuth.password, { exact: true }).fill('weakpasswordonly');
  await page.getByRole('button', { name: en.emailAuth.signUp, exact: true }).click();
  await expect(page.getByRole('alert')).toHaveText(en.emailAuth.weakPassword);
  expect(signups).toBe(0);
  await page.getByLabel(en.emailAuth.password, { exact: true }).fill('Test-Only-Password1!');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('email-signup.png'), fullPage: true });
  await page.getByRole('button', { name: en.emailAuth.signUp, exact: true }).click();
  await expect(page).toHaveURL(/\/home$/, { timeout: 15000 });
  expect(signups).toBe(1);
});

test('an expired recovery URL cannot reuse an unrelated signed-in session', async ({ page }) => {
  await setup(page);
  let updates = 0;
  await page.route('**/auth/v1/user', async route => {
    if (route.request().method() === 'PUT') updates++;
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify(user) });
  });
  await page.goto('/reset-password#error=access_denied&error_code=otp_expired');
  await expect(page.getByRole('alert')).toHaveText(en.emailAuth.expired);
  await expect(page.getByRole('button', { name: en.emailAuth.savePassword })).toHaveCount(0);
  await expect(page.getByRole('button', { name: en.emailAuth.sendReset })).toBeVisible();
  expect(updates).toBe(0);
});

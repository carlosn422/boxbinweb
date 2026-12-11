import { test, expect, type Page } from '@playwright/test';
import { setup, owner } from './records-fixture';
import { readFileSync } from 'node:fs';

async function nativePortal(page: Page, seedSession = true) {
  await setup(page, { seedSession });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    const messages: { type: string }[] = [];
    Object.assign(window, {
      nativeMessages: messages,
      ReactNativeWebView: { postMessage: (message: string) => messages.push(JSON.parse(message)) },
    });
  });
  await page.route('**/functions/v1/boxbin-billing', route => route.fulfill({ contentType: 'application/json', body: '[]' }));
}

for (const path of ['/tokens-ai', '/billing']) {
  test(`native portal preserves app language through session exchange and reload on ${path}`, async ({ page }) => {
    await nativePortal(page, false);
    const es = JSON.parse(readFileSync('src/locales/es/translation.json', 'utf8'));
    const token = `${Buffer.from('{}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: owner, exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url')}.test`;
    await page.goto(`/login-by-token?token=${encodeURIComponent(token)}&refresh_token=fixture&url=${encodeURIComponent(path)}&lang=es-MX`);
    await expect.poll(() => new URL(page.url()).pathname).toBe(path);
    expect(new URL(page.url()).searchParams.get('lang')).toBe('es');
    await expect(page.locator('html')).toHaveAttribute('lang', 'es');
    // The shared fixture resets web storage to English on reload. The URL
    // must retain the app's Spanish choice even without another native event.
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('lang', 'es');
    expect(await page.evaluate(() => localStorage.getItem('lang'))).toBe('es');
    await expect(page.getByRole('button', { name: es.nativePortal.backToApp, exact: true })).toBeVisible();
  });

  test(`native portal initializes its own full session and retains it after reload on ${path}`, async ({ page }, info) => {
    // No localStorage fixture seed: the real login-by-token route must establish
    // a session through Supabase, as the app does without auth injection.
    await nativePortal(page, false);
    const token = `${Buffer.from('{}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: owner, exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url')}.test`;
    await page.goto(`/login-by-token?token=${encodeURIComponent(token)}&refresh_token=fixture&url=${encodeURIComponent(path)}`);
    await expect.poll(() => new URL(page.url()).pathname).toBe(path);
    const readSession = () => page.evaluate(() => {
      const key = Object.keys(localStorage).find(key => /^sb-.+-auth-token$/.test(key));
      const session = key ? JSON.parse(localStorage.getItem(key) || 'null') : null;
      return { actor: session?.user?.id, expiresAt: session?.expires_at, hasRefresh: !!session?.refresh_token };
    });
    await expect.poll(readSession).toMatchObject({ actor: owner, hasRefresh: true });
    const before = await readSession();
    expect(before.expiresAt).toBeGreaterThan(Date.now() / 1000);
    await page.reload();
    await expect(page.getByRole('button', { name: 'Back to the app', exact: true })).toBeVisible();
    if (path === '/billing') await expect(page.getByRole('heading', { name: 'No Plans Available' })).toBeVisible();
    else await expect(page.locator('h1')).toBeVisible();
    expect(new URL(page.url()).pathname).toBe(path);
    expect(await readSession()).toEqual(before);
    await expect(page.getByText('Welcome back', { exact: true })).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('portal-after-return.png'), fullPage: true });
  });
}

test('native portal skips the splash and Back closes the app screen instead of navigating web history', async ({ page }) => {
  await nativePortal(page);
  await page.goto('/tokens-ai');
  const back = page.getByRole('button', { name: 'Back to the app', exact: true });
  await expect(back).toBeVisible();
  await expect(page.locator('.boxbin-launch, #boxbin-bootstrap')).toHaveCount(0);
  await expect(page.locator('h1')).toBeVisible();
  await back.click();
  const messages = await page.evaluate(() => (window as unknown as { nativeMessages: { type: string }[] }).nativeMessages);
  expect(messages.some(message => message.type === 'NATIVE_BACK_READY')).toBe(true);
  expect(messages.at(-1)?.type).toBe('CLOSE_PORTAL');
  await expect(page).toHaveURL(/\/tokens-ai$/);
});

test('Back is available during native session exchange without the authentication loading card', async ({ page }) => {
  await nativePortal(page);
  let release: () => void = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/auth/v1/user*', async route => { await gate; await route.fallback(); });
  const token = `${Buffer.from('{}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: owner, exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url')}.test`;
  try {
    await page.goto(`/login-by-token?token=${encodeURIComponent(token)}&refresh_token=fixture&url=/tokens-ai`);
    await page.getByRole('button', { name: 'Back to the app', exact: true }).click();
    await expect(page.locator('.boxbin-launch, #boxbin-bootstrap')).toHaveCount(0);
    await expect(page.getByText('Authenticating Session', { exact: true })).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as { nativeMessages: { type: string }[] }).nativeMessages.some(message => message.type === 'CLOSE_PORTAL'))).toBe(true);
  } finally { release(); }
});

test('native token balance loading keeps Back usable without a full-screen loader', async ({ page }, info) => {
  await nativePortal(page);
  let release: () => void = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/rest/v1/rpc/app_token_balance', async route => {
    await gate;
    await route.fulfill({ contentType: 'application/json', body: '250' });
  });
  try {
    await page.goto('/tokens-ai');
    await expect(page.getByRole('button', { name: 'Back to the app', exact: true })).toBeVisible();
    await expect(page.locator('.boxbin-launch, .animate-spin')).toHaveCount(0);
    await expect(page.locator('h1')).toHaveCount(0);
    release();
    await expect(page.locator('h1')).toBeVisible();
    await page.screenshot({ path: info.outputPath('native-tokens-back.png'), fullPage: true });
  } finally { release(); }
});

test('a mobile browser without the native bridge keeps the intro and does not show app navigation', async ({ page }) => {
  await setup(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/login?app=react-native');
  await expect(page.locator('.boxbin-launch')).toBeVisible();
  await expect(page.locator('.native-app-navigation')).toHaveCount(0);
  await expect(page.locator('.boxbin-launch')).toHaveCount(0, { timeout: 8000 });
  await expect(page.locator('.native-app-navigation')).toHaveCount(0);
});

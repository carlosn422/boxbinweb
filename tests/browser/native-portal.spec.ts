import { test, expect, type Page } from '@playwright/test';
import { setup, owner } from './records-fixture';

async function nativePortal(page: Page) {
  await setup(page);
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

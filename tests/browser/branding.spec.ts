import { test, expect } from '@playwright/test';
import { setup } from './records-fixture';

for (const viewport of [{ width: 320, height: 740 }, { width: 844, height: 390 }, { width: 820, height: 1180 }, { width: 1440, height: 900 }]) {
  test(`launch and login branding fit ${viewport.width}x${viewport.height}`, async ({ page }, info) => {
    await page.setViewportSize(viewport);
    await setup(page);
    await page.addInitScript(() => { localStorage.clear(); localStorage.setItem('lang', 'es'); });
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto('/login');
    const intro = page.locator('.boxbin-launch');
    await expect(intro).toBeVisible();
    await expect(intro.locator('.boxbin-launch-block')).toHaveCount(5);
    await expect(intro).toContainText('Guárdalo. Escanéalo. Encuéntralo.');
    await expect(page.locator('#root > div[inert]')).toHaveCount(1);
    await expect(intro.locator('.boxbin-launch-slogan')).toHaveCSS('opacity', '1');
    const box = await intro.locator('.boxbin-launch-content').boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width);
    expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height);
    await page.screenshot({ path: info.outputPath('splash.png') });
    await expect(intro).toHaveCount(0, { timeout: 8000 });
    await expect(page.locator('#root > div[inert]')).toHaveCount(0);
    await expect(page.getByRole('img', { name: 'BoxBin', exact: true })).toHaveCount(2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath('login.png'), fullPage: true });
    expect(errors).toEqual([]);
  });
}

test('reduced motion skips the intro delay and navigation does not replay it', async ({ page }, info) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1280, height: 900 });
  await setup(page);
  await page.context().grantPermissions(['microphone']);
  await page.goto('/home');
  await expect(page.locator('.boxbin-launch')).toHaveCount(0, { timeout: 2000 });
  const brand = page.locator('.boxbin-sidebar .boxbin-brand');
  await expect(brand).toBeVisible();
  await brand.hover();
  await expect(brand.locator('.boxbin-logo-bounce')).toHaveCSS('animation-name', 'none');
  await page.screenshot({ path: info.outputPath('dashboard.png'), fullPage: true });
  await page.getByRole('button', { name: 'Collapse sidebar', exact: true }).click();
  await expect(brand.locator('.boxbin-wordmark-name')).toHaveCount(0);
  await brand.click();
  await expect(page).toHaveURL(/\/home$/);
  await expect(page.locator('.boxbin-launch')).toHaveCount(0);
  await page.getByRole('button', { name: 'Expand sidebar', exact: true }).click();
  await page.locator('.boxbin-nav-item').filter({ hasText: 'Locations' }).click();
  await expect(page).toHaveURL(/\/locations$/);
  await expect(page.locator('.boxbin-launch')).toHaveCount(0);
});

test('browser and install icons serve the new brand', async ({ request }) => {
  const manifest = await (await request.get('/site.webmanifest')).json();
  expect(manifest.background_color).toBe('#FDF8EE');
  for (const icon of manifest.icons) {
    const response = await request.get(icon.src);
    expect(response.ok()).toBe(true);
    expect(response.headers()['content-type']).toContain('image/png');
  }
  const favicon = await request.get('/favicon.svg');
  expect(await favicon.text()).toContain('#FFE58A');
  expect((await request.get('/favicon.ico')).ok()).toBe(true);
});

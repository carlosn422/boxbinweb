import { test, expect, type Page } from '@playwright/test';
import { setup } from './records-fixture';

async function prepare(page: Page) {
  await setup(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => {
    const state = window as unknown as { micRequests: number; permissionDialogs: number };
    state.micRequests = 0;
    state.permissionDialogs = 0;
    navigator.mediaDevices.getUserMedia = async () => {
      state.micRequests++;
      throw new Error('Startup must not activate the microphone');
    };
    new MutationObserver(records => {
      for (const record of records) for (const node of record.addedNodes) {
        if (node instanceof Element && (node.matches('[role="dialog"]') || node.querySelector('[role="dialog"]'))) state.permissionDialogs++;
      }
    }).observe(document, { subtree: true, childList: true });
  });
}

async function simulatePermission(page: Page, initial: PermissionState) {
  await page.addInitScript(initial => {
    let state = initial;
    const permission = new EventTarget();
    Object.defineProperty(permission, 'state', { get: () => state });
    Object.defineProperty(navigator.permissions, 'query', { value: async () => permission });
    Object.assign(window, { setMicPermission: (next: PermissionState) => { state = next; permission.dispatchEvent(new Event('change')); } });
  }, initial);
}

test('Chrome grant without a BoxBin setup flag opens the dashboard without a permission dialog or recording', async ({ page, context }) => {
  await prepare(page);
  await context.grantPermissions(['microphone']);
  await page.goto('/home');
  await expect(page.locator('.boxbin-sidebar')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('boxbin.web.permissions.setup.v1'))).toBe('done');
  expect(await page.evaluate(() => (window as unknown as { permissionDialogs: number }).permissionDialogs)).toBe(0);
  await page.reload();
  await expect(page.locator('.boxbin-sidebar')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { micRequests: number }).micRequests)).toBe(0);
  await page.getByRole('button', { name: 'Browser permissions', exact: true }).click();
  await expect(page.getByText('Microphone enabled. You can now call BoxBin.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Set up microphone', exact: true })).toHaveCount(0);
});

test('skipping an ungranted permission is remembered across navigation and reload', async ({ page }) => {
  await prepare(page);
  await simulatePermission(page, 'prompt');
  await page.goto('/home');
  await page.getByRole('button', { name: 'Continue without granting', exact: true }).click();
  await expect(page.locator('.boxbin-sidebar')).toBeVisible();
  await page.reload();
  await expect(page.locator('.boxbin-sidebar')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { micRequests: number }).micRequests)).toBe(0);
});

test('granting permission in browser settings closes the automatic notice and manual settings track revocation', async ({ page }) => {
  await prepare(page);
  await simulatePermission(page, 'prompt');
  await page.goto('/home');
  await expect(page.getByRole('button', { name: 'Set up microphone', exact: true })).toBeVisible();
  await page.evaluate(() => (window as unknown as { setMicPermission: (s: PermissionState) => void }).setMicPermission('granted'));
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('.boxbin-sidebar')).toBeVisible();
  await page.getByRole('button', { name: 'Browser permissions', exact: true }).click();
  await expect(page.getByText('Microphone enabled. You can now call BoxBin.')).toBeVisible();
  await page.evaluate(() => (window as unknown as { setMicPermission: (s: PermissionState) => void }).setMicPermission('denied'));
  await expect(page.getByRole('button', { name: 'Check permission', exact: true })).toBeVisible();
  await expect(page.getByText('Microphone enabled. You can now call BoxBin.')).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { micRequests: number }).micRequests)).toBe(0);
});

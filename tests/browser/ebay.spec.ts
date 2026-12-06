import { test, expect } from '@playwright/test';
import { setup, owner, timestamp, en } from './records-fixture';

test('eBay setup pending is honest and does not offer a working connection', async ({ page }) => {
  await setup(page);
  await page.route('**/functions/v1/boxbin-ebay', route => route.fulfill({ json: { configured: false, connected: false, environment: 'sandbox', listings: [] } }));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/sales/ebay');
  await expect(page.getByText(en.ebay.pending, { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: en.ebay.connect, exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: en.ebay.publish, exact: true })).toHaveCount(0);
  await page.screenshot({ path: '.ebay-integration.local/pending-mobile.png', fullPage: true });
});

test('seller can review required category details and explicitly publish an inventory item', async ({ page }) => {
  const state = await setup(page);
  state.rows.items.push({ id: 'item-ebay', userId: owner, name: 'Camera kit', description: 'Working camera with strap', quantity: 3, cuantity: '3', sale_price: '45.00', value: '20', imageUrl: 'https://images.example.com/camera.jpg', createdAt: timestamp });
  const listings: any[] = [], calls: any[] = [];
  await page.route('**/functions/v1/boxbin-ebay', async route => {
    const body = route.request().postDataJSON(); calls.push(body);
    expect(body.owner).toBe(owner);
    let result: any;
    if (body.action === 'status') result = { configured: true, connected: true, environment: 'sandbox', username: 'boxbin-test', listings };
    else if (body.action === 'options') result = { payment: [{ id: '1', name: 'Managed payments' }], shipping: [{ id: '2', name: 'US shipping' }], returns: [{ id: '3', name: '30 day returns' }], locations: [{ id: 'home', name: 'New York' }] };
    else if (body.action === 'categories') result = { categories: [{ id: '123', name: 'Cameras' }] };
    else if (body.action === 'category') result = { conditions: [{ id: 'USED_EXCELLENT', name: 'Used' }], aspects: [{ name: 'Brand', required: true, selectionOnly: true, values: ['Canon','Nikon'] }] };
    else if (body.action === 'publish') {
      expect(body.confirm).toBe(true); expect(body.itemId).toBe('item-ebay');
      expect(body.draft.aspects.Brand).toEqual(['Canon']);
      expect(body.draft.quantity).toBe('2');
      expect(body.draft.price).toBe('45.00');
      listings.push({ id: 'listing-1', item_id: 'item-ebay', state: 'active', listing_id: '200' }); result = { listingId: '200' };
    } else throw new Error('Unexpected action '+body.action);
    return route.fulfill({ json: result });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/sales/ebay');
  await page.getByRole('combobox', { name: new RegExp(en.ebay.chooseItem) }).selectOption('item-ebay');
  await page.getByLabel(en.ebay.quantity, { exact: true }).fill('2');
  await page.getByRole('button', { name: en.ebay.search, exact: true }).click();
  await page.getByRole('combobox', { name: /^Category/ }).selectOption('123');
  await page.getByRole('combobox', { name: /^Condition/ }).selectOption('USED_EXCELLENT');
  await page.getByRole('combobox', { name: /^Brand/ }).selectOption('Canon');
  await page.getByRole('combobox', { name: /^Payment policy/ }).selectOption('1');
  await page.getByRole('combobox', { name: /^Shipping policy/ }).selectOption('2');
  await page.getByRole('combobox', { name: /^Return policy/ }).selectOption('3');
  await page.getByRole('combobox', { name: /^Shipping origin/ }).selectOption('home');
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: '.ebay-integration.local/publication-mobile.png', fullPage: true });
  page.on('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: en.ebay.publish, exact: true }).click();
  await expect(page.getByRole('link', { name: en.ebay.view })).toHaveAttribute('href', 'https://www.sandbox.ebay.com/itm/200');
  expect(calls.filter(c => c.action === 'publish')).toHaveLength(1);
  expect(state.rows.items[0].value).toBe('20');
});

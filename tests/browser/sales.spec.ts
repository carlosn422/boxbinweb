import { test, expect } from '@playwright/test';
import { setup, owner, timestamp, en } from './records-fixture';

test('partial sale retains valuation, survives removing a listing and restores stock only once', async ({ page }) => {
  const state = await setup(page);
  state.rows.item_sales = [];
  state.rows.bins.push({ id: 'sales-bin', userId: owner, name: 'Garage' });
  state.rows.items.push({ id: 'sales-item', userId: owner, name: 'Camera kit', description: 'Used camera', binId: 'sales-bin', quantity: 10, cuantity: '10', value: '50', sale_price: '12.50', sale_status: 'for_sale', createdAt: timestamp });
  let attempts = 0;
  await page.route('**/rest/v1/rpc/inventory_record_sale', async route => {
    attempts++;
    const body = route.request().postDataJSON();
    expect(body.p_quantity).toBe(2); expect(body.p_unit_price).toBe(12.5); expect(body.p_expected_quantity).toBe(10);
    const item = state.rows.items[0];
    if (!state.rows.item_sales.some(s => s.id === body.p_request)) {
      item.quantity -= body.p_quantity; item.cuantity = String(item.quantity);
      state.rows.item_sales.push({ id: body.p_request, item_id: item.id, owner_id: owner, item_name: item.name, quantity: body.p_quantity, unit_price: body.p_unit_price, currency: 'USD', sold_at: timestamp, reversed_at: null, stock_applied: true });
    }
    // Simulate a lost success response. Retry must use the same receipt.
    if (attempts === 1) return route.fulfill({ status: 503, json: { message: 'temporary unavailable' } });
    await route.fulfill({ json: item });
  });
  await page.route('**/rest/v1/rpc/inventory_reverse_sale', async route => {
    const record = state.rows.item_sales.find(s => s.id === route.request().postDataJSON().p_sale);
    const item = state.rows.items[0];
    if (!record.reversed_at) { item.quantity += record.quantity; item.cuantity = String(item.quantity); record.reversed_at = timestamp; }
    await route.fulfill({ json: item });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/sales');
  await page.getByRole('button', { name: en.sales.recordSale, exact: true }).click();
  await page.getByLabel(en.sales.soldQuantity).fill('2');
  await page.getByLabel(en.sales.unitPrice).fill('12,50');
  await page.getByRole('button', { name: en.sales.confirmSale, exact: true }).click();
  await expect(page.getByText(en.sales.updateError, { exact: true })).toBeVisible();
  await page.getByRole('button', { name: en.sales.confirmSale, exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(state.rows.items[0].quantity).toBe(8); expect(state.rows.items[0].value).toBe('50');
  expect(state.rows.item_sales).toHaveLength(1);
  page.on('dialog', dialog => dialog.accept());
  await page.getByTitle(en.sales.removeFromSales, { exact: true }).click();
  await expect.poll(() => state.rows.items[0].sale_status).toBe('not_for_sale');
  await page.reload();
  await expect(page.getByText('Camera kit', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: en.sales.reverse, exact: true }).click();
  await expect(page.getByText(en.sales.reversed, { exact: true })).toBeVisible();
  expect(state.rows.items[0].quantity).toBe(10);
  await expect(page.getByRole('button', { name: en.sales.reverse, exact: true })).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: '.sales-fix-20261205.local/mobile-history.png', fullPage: true });
});

test('editing the sale price accepts decimals without overwriting inventory value', async ({ page }) => {
  const state = await setup(page);
  state.rows.item_sales = [];
  state.rows.items.push({ id: 'sales-item', userId: owner, name: 'Monitor', binId: 'bin', quantity: 0, cuantity: '0', value: '80', sale_price: '15', sale_status: 'for_sale', createdAt: timestamp });
  await page.goto('/sales');
  await expect(page.getByRole('button', { name: en.sales.recordSale, exact: true })).toBeDisabled();
  await page.getByTitle(en.sales.editListing, { exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('input').first().fill('12,50');
  await dialog.getByRole('button', { name: en.actions.save || "Save", exact: true }).click();
  await expect.poll(() => state.rows.items[0].sale_price).toBe('12.50');
  expect(state.rows.items[0].value).toBe('80');
  expect(state.writes.at(-1).body).not.toHaveProperty('value');
});

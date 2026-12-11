import { readFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { setup, owner, en } from './records-fixture';

async function billingPage(page: Page, status: string | null = 'past_due', configured = true) {
  await setup(page);
  const state = { status, planFailure: false, syncFailure: false, operations: [] as string[], catalog: [] as any[], requests: [] as any[], coupon: null as any, creditFailure: false, zeroInvoice: false, savedMethods: [] as any[], saveFailure: false };
  const plan = { id: 'price_A', unit_amount: 1000, currency: 'usd', recurring: { interval: 'month' }, metadata: { bins: '100', items: '100' }, product: { name: 'Starter', metadata: { bins: '100', items: '100' } } };
  state.catalog = [plan];
  if (configured) {
    await page.route('**/src/config/stripe.ts*', route => route.fulfill({ contentType: 'application/javascript', body: 'export const STRIPE_PUBLISHABLE_KEY="pk_test_browserfixture";' }));
  }
  await page.addInitScript(() => {
    const w = window as any;
    w.__stripeCalls = { create: 0, confirm: 0, setup: 0 };
    w.__stripeError = null;
    w.__billingStripe = {
      async retrievePaymentIntent() { return { paymentIntent: { id: 'pi_fixture', status: w.__walletPaid ? 'succeeded' : 'requires_payment_method', amount: w.__walletMismatch ? 999999 : w.__walletElements?.amount ?? 1000, currency: 'usd' } }; },
      async createPaymentMethod(params: any) { w.__stripeCalls.create++; w.__methodFromWallet = !!params.elements; return { paymentMethod: { id: 'pm_fixture', billing_details: { name: 'Wallet Customer', email: 'wallet@example.test', address: { line1: 'Wallet address', city: 'City', state: 'State', postal_code: '10001', country: 'US' } } } }; },
      async confirmPayment(params: any) { w.__walletConfirmCalls = (w.__walletConfirmCalls || 0) + 1; w.__walletConfirmParams = { hasElements: !!params.elements, paymentMethod: params.confirmParams?.payment_method, redirect: params.redirect }; if (w.__stripeError) return { error: { message: w.__stripeError } }; w.__walletPaid = true; return { paymentIntent: { id: 'pi_fixture', status: 'succeeded' } }; },
      async confirmSetup() { w.__walletSetupCalls = (w.__walletSetupCalls || 0) + 1; return { setupIntent: { id: 'seti_fixture', status: 'succeeded' } }; },
      async confirmCardPayment(params: any, data: any) {
        w.__cardConfirmMethod = data?.payment_method; if (!w.__stripeError) w.__walletPaid = true;
        w.__stripeCalls.confirm++;
        return w.__stripeError ? { error: { type: 'card_error', message: w.__stripeError } } : { paymentIntent: { id: 'pi_fixture', status: 'succeeded' } };
      },
      async confirmCardSetup() { w.__stripeCalls.setup++; return { setupIntent: { id: 'seti_fixture', status: 'succeeded' } }; },
    };
  });
  await page.route('**/node_modules/.vite/deps/@stripe_stripe-js.js*', route => route.fulfill({ contentType: 'application/javascript', body: 'export const loadStripe=()=>Promise.resolve(window.__billingStripe);' }));
  await page.route('**/node_modules/.vite/deps/@stripe_react-stripe-js.js*', route => route.fulfill({ contentType: 'application/javascript', body: `
    import React from '/node_modules/.vite/deps/react.js';
    const Context=React.createContext(null);
    export const Elements=({children,options})=>React.createElement(Context.Provider,{value:React.useMemo(()=>({options,getElement:()=>({}),submit:async()=>{window.__walletSubmits=(window.__walletSubmits||0)+1;return {};} }),[options])},children);
    export const ExpressCheckoutElement=(props)=>{
      const elements=React.useContext(Context);
      window.__walletElements=elements.options; window.__walletOptions=props.options;
      React.useEffect(()=>{props.onReady({availablePaymentMethods:window.__walletAvailable?{applePay:true}:undefined});},[]);
      if(!window.__walletAvailable)return null;
      return React.createElement('button',{type:'button','aria-label':'Test Apple Pay',style:{width:'100%',height:48,background:'black',color:'white',borderRadius:12},onClick:()=>{
        props.onClick({expressPaymentType:'apple_pay',reject:()=>{},resolve:details=>{
          window.__walletResolved=details;
          if(window.__walletCancel){props.onCancel();return;}
          props.onConfirm({expressPaymentType:'apple_pay',paymentFailed:result=>{window.__walletFailure=result;}});
        }});
      }},'Apple Pay');
    };
    export const CardElement=()=>React.createElement('input',{'aria-label':'Test card',className:'w-full border p-3'});
    export const useStripe=()=>window.__billingStripe;
    export const useElements=()=>React.useContext(Context);
  ` }));
  await page.route('**/rest/v1/subscriptions*', route => {
    const filter = new URL(route.request().url()).searchParams.get('status');
    const matches = !filter || filter === `eq.${state.status}` || (filter.startsWith('in.') && filter.slice(4, -1).split(',').includes(state.status || ''));
    const sub = state.status && matches ? { id: 'local_sub', userId: owner, status: state.status, planId: 'price_A', stripeSubscriptionId: 'sub_fixture' } : null;
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify(route.request().headers().accept?.includes('vnd.pgrst.object') ? sub : sub ? [sub] : []) });
  });
  await page.route('**/functions/v1/get-plan-by-id', route => route.fulfill({ status: state.planFailure ? 503 : 200, contentType: 'application/json', body: JSON.stringify(state.planFailure ? { error: 'unavailable' } : plan) }));
  await page.route('**/functions/v1/boxbin-billing', route => {
    const body = route.request().postDataJSON(); state.requests.push(body);
    const operation = body.operation;
    if (operation !== 'saved_payment_methods') state.operations.push(operation);
    let data: any;
    let status = 200;
    if (operation === 'saved_payment_methods') data = { methods: state.savedMethods };
    else if (operation === 'forget_payment_method') { state.savedMethods = []; data = { success: true }; }
    else if (operation === 'configure_token_payment_method') data = { success: true };
    else if (operation === 'remember_payment_method') { if (state.saveFailure) { status = 503; data = { code: 'BILLING_SAVE_FAILED' }; } else data = { success: true }; }
    else if (operation === 'plans') data = state.catalog;
    else if (operation === 'create_token_payment') data = { paymentIntentId: 'pi_fixture', clientSecret: 'token_secret' };
    else if (operation === 'credit_tokens') { if (state.creditFailure) { status = 503; data = { code: 'BILLING_SAVE_FAILED' }; } else data = { success: true }; }
    else if (operation === 'validate_coupon') data = { valid: !!state.coupon, coupon: state.coupon };
    else if (operation === 'setup_payment_method') data = { setupIntentId: 'seti_fixture', clientSecret: 'setup_secret' };
    else if (operation === 'update_payment_method') { state.status = 'active'; data = { subscriptionId: 'sub_fixture', status: 'active', paymentStatus: 'succeeded' }; }
    else if (operation === 'create_subscription' && state.zeroInvoice) data = { subscriptionId: 'sub_fixture', status: 'active', setupClientSecret: 'setup_secret' };
    else if (operation === 'create_subscription') data = { subscriptionId: 'sub_fixture', status: 'incomplete', paymentStatus: 'requires_payment_method', clientSecret: 'payment_secret' };
    else if (operation === 'sync_subscription') {
      if (state.syncFailure) { status = 503; data = { code: 'BILLING_SAVE_FAILED' }; }
      else { state.status = 'active'; data = { subscriptionId: 'sub_fixture', status: 'active' }; }
    } else throw new Error(`Unexpected billing mutation: ${operation}`);
    return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
  });
  return state;
}

test('billing return refreshes a late subscription without a page reload or another sign-in', async ({ page }) => {
  const state = await billingPage(page, 'past_due');
  await page.goto('/billing/active-subscription');
  await expect(page.getByText(en.billingRecovery.status.past_due, { exact: true }).first()).toBeVisible();
  state.status = 'active';
  await page.evaluate(() => window.dispatchEvent(new Event('boxbin:billing-refresh')));
  await expect(page.getByText(en.billingRecovery.status.active, { exact: true }).first()).toBeVisible();
  expect(state.operations).not.toContain('create_subscription');
});

test('a missing subscription has an honest empty state and the dashboard leads to plan selection', async ({ page }) => {
  await billingPage(page, null);
  await page.goto('/billing/active-subscription');
  await expect(page.getByText(en.subscription.noPlan, { exact: true })).toBeVisible();
  await page.goto('/home');
  await expect(page).toHaveURL(/\/billing$/);
});

test('new social users wait for Free initialization before the dashboard subscription check', async ({ page }) => {
  const state = await billingPage(page, null);
  await page.route('**/rest/v1/rpc/app_sync_profile', async route => {
    await new Promise(resolve => setTimeout(resolve, 250));
    state.status = 'active';
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ id: owner }) });
  });
  await page.goto('/home');
  await expect(page.getByRole('main')).toBeVisible();
  await expect(page).toHaveURL(/\/home$/);
});

for (const width of [390, 1280]) {
  test(`overdue subscription updates card and pays existing invoice (${width}px)`, async ({ page }, info) => {
    const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
    await page.setViewportSize({ width, height: 900 });
    const state = await billingPage(page);
    await page.goto('/billing/active-subscription');
    await page.getByRole('button', { name: en.billingRecovery.updateCard, exact: true }).first().click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: en.billingRecovery.updateCard })).toBeVisible();
    await expect(dialog.getByLabel('Test card')).toBeVisible();
    await page.screenshot({ path: info.outputPath(`payment-card-${width}.png`), fullPage: true, animations: 'disabled' });
    await dialog.getByRole('button', { name: en.billingRecovery.saveCard }).click();
    await expect(dialog).not.toBeVisible();
    expect(state.operations).toEqual(['setup_payment_method', 'update_payment_method', 'sync_subscription']);
    expect(errors).toEqual([]);
  });
}

test('failed plan lookup preserves subscription and still permits payment recovery', async ({ page }) => {
  const state = await billingPage(page, 'unpaid'); state.planFailure = true;
  await page.goto('/subscription');
  await expect(page.getByText(en.billingRecovery.planDetailsUnavailable)).toBeVisible();
  await expect(page.getByText(en.billingRecovery.status.unpaid, { exact: true })).toBeVisible();
  await page.getByRole('button', { name: en.billingRecovery.updateCard }).first().click();
  await expect(page.getByRole('dialog').getByLabel('Test card')).toBeVisible();
});

test('expired checkout remains visible with an action to choose a new plan', async ({ page }) => {
  await billingPage(page, 'incomplete_expired');
  await page.goto('/subscription');
  await expect(page.getByText(en.billingRecovery.status.incomplete_expired, { exact: true })).toBeVisible();
  await page.getByRole('button', { name: en.billingRecovery.choosePlan, exact: true }).click();
  await expect(page).toHaveURL(/\/billing$/);
});

test('missing publishable key shows a recoverable message instead of an exception', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await billingPage(page, 'past_due', false);
  // Explicitly emulate missing deployment configuration regardless of runner env.
  await page.route('**/src/config/stripe.ts*', route => route.fulfill({ contentType: 'application/javascript', body: 'export const STRIPE_PUBLISHABLE_KEY=undefined;' }));
  await page.goto('/subscription');
  await page.getByRole('button', { name: en.billingRecovery.updateCard }).first().click();
  await expect(page.getByRole('alert').filter({ hasText: en.billingRecovery.unavailable })).toBeVisible();
  await expect(page.getByRole('button', { name: en.billingRecovery.saveCard })).toBeDisabled();
  expect(errors).toEqual([]);
});

test('a paid checkout retries only synchronization and preserves card-decline messages', async ({ page }) => {
  const state = await billingPage(page, null); state.syncFailure = true;
  // WebView success avoids leaving the checkout while inspecting request counts.
  await page.addInitScript(() => { (window as any).ReactNativeWebView = { postMessage() {} }; });
  await page.goto('/billing');
  await page.getByRole('button', { name: en.subscription.selectPlan, exact: true }).click();
  await page.locator('#nameOnCard').fill('Test');
  await page.evaluate(() => { (window as any).__stripeError = 'Your card was declined.'; });
  await page.locator('button[type=submit]').click();
  await expect(page.getByRole('alert').filter({ hasText: 'Your card was declined.' })).toBeVisible();
  await page.evaluate(() => { (window as any).__stripeError = null; });
  await page.locator('button[type=submit]').click();
  await expect(page.getByRole('alert').filter({ hasText: en.billingRecovery.syncPending })).toBeVisible();
  const before = await page.evaluate(() => ({ ...(window as any).__stripeCalls }));
  const creations = state.operations.filter(op => op === 'create_subscription').length;
  state.syncFailure = false;
  await page.locator('button[type=submit]').click();
  await expect.poll(() => state.operations.filter(op => op === 'sync_subscription').length).toBe(2);
  expect(state.operations.filter(op => op === 'create_subscription')).toHaveLength(creations);
  expect(await page.evaluate(() => (window as any).__stripeCalls)).toEqual(before);
});

for (const scenario of [
  { name: 'small-phone', width: 320, height: 740 },
  { name: 'iphone', width: 390, height: 844 },
  { name: 'iphone-spanish', width: 390, height: 844, spanish: true },
  { name: 'iphone-landscape', width: 844, height: 390, ios: true },
  { name: 'native-tablet', width: 1024, height: 768, native: true },
  { name: 'desktop', width: 1440, height: 900 },
]) {
  test(`plan and token presentation: ${scenario.name}`, async ({ page }, info) => {
    const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
    await page.setViewportSize(scenario);
    const state = await billingPage(page, null);
    const labels = scenario.spanish ? JSON.parse(readFileSync('src/locales/es/translation.json', 'utf8')) : en;
    if (scenario.spanish) await page.addInitScript(() => localStorage.setItem('lang', 'es'));
    state.catalog.push({ ...state.catalog[0], id: 'price_pro', unit_amount: 2000, product: { name: 'Pro' } });
    state.catalog.push({ id: 'price_tokens', unit_amount: 500, currency: 'usd', metadata: { tokens: '1000' }, product: { name: '1,000 tokens' } });
    if (scenario.native) await page.addInitScript(() => { (window as any).ReactNativeWebView = { postMessage() {} }; });
    if (scenario.ios) await page.addInitScript(() => Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile Safari/604.1' }));
    for (const route of ['/billing', '/tokensai']) {
      await page.goto(route);
      const plan = route === '/billing';
      const select = page.getByRole('button', { name: plan ? labels.subscription.selectPlan : labels.tokens.selectPackageBtn, exact: true }).first();
      await expect(select).toBeVisible();
      await page.screenshot({ path: info.outputPath(`paywall-${plan ? 'plans' : 'tokens'}-${scenario.name}.png`), animations: 'disabled', fullPage: true });
      await select.click();
      const sheet = page.locator('.checkout-sheet');
      if (scenario.name === 'desktop') {
        await expect(page.getByRole('dialog')).toHaveCount(0);
        await expect(page.getByLabel('Test card')).toBeVisible();
      } else {
        await expect(sheet).toBeVisible();
        await expect(sheet.getByLabel('Test card')).toHaveCount(1);
        await expect.poll(async () => { const box = await sheet.boundingBox(); return Math.abs(box!.y + box!.height - scenario.height); }).toBeLessThan(2);
        const bounds = await sheet.boundingBox();
        expect(bounds!.x).toBeGreaterThanOrEqual(0);
        expect(bounds!.y).toBeGreaterThanOrEqual(0);
        expect(Math.abs(bounds!.y + bounds!.height - scenario.height)).toBeLessThan(2);
        await page.screenshot({ path: info.outputPath(`sheet-top-${plan ? 'plan' : 'tokens'}-${scenario.name}.png`), animations: 'disabled' });
        await sheet.locator('#nameOnCard').fill('Test Customer');
        await expect(sheet.locator('button[type="submit"]')).toHaveCount(1);
        await sheet.locator('button[type="submit"]').scrollIntoViewIfNeeded();
        await page.screenshot({ path: info.outputPath(`${plan ? 'plan' : 'tokens'}-${scenario.name}.png`), animations: 'disabled' });
        await sheet.getByRole('button', { name: labels.billingSheet.close, exact: true }).click();
        await expect(sheet).toHaveCount(0);
        await select.click();
        await expect(sheet).toBeVisible();
        await page.evaluate(() => window.dispatchEvent(new Event('boxbin:close-checkout')));
        await expect(sheet).toHaveCount(0);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    }
    expect(state.operations.every(op => op === 'plans')).toBe(true);
    expect(errors).toEqual([]);
  });
}

test('sheet preserves entered details on rotation and cannot close during payment', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await billingPage(page, null);
  await page.goto('/billing');
  await page.getByRole('button', { name: en.subscription.selectPlan, exact: true }).click();
  const sheet = page.locator('.checkout-sheet');
  await sheet.locator('#nameOnCard').fill('Test');
  await page.setViewportSize({ width: 844, height: 390 });
  await expect(sheet.locator('#nameOnCard')).toHaveValue('Test');
  await page.evaluate(() => {
    const w = window as any;
    w.__billingStripe.confirmCardPayment = () => new Promise(resolve => { w.__finishPayment = () => resolve({ error: { message: 'Declined for test' } }); });
  });
  await sheet.locator('button[type=submit]').click();
  await expect(sheet.getByRole('button', { name: en.billingSheet.close, exact: true })).toBeDisabled();
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.dispatchEvent(new Event('boxbin:close-checkout')));
  await expect(sheet).toBeVisible();
  await expect.poll(() => page.evaluate(() => typeof (window as any).__finishPayment)).toBe('function');
  // Model Stripe's bank-authentication iframe outside the checkout portal.
  await page.evaluate(() => {
    const frame = document.createElement('iframe');
    frame.id = 'bank-authentication';
    frame.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;z-index:99999;background:white';
    document.body.appendChild(frame);
    const button = frame.contentDocument!.createElement('button');
    button.textContent = 'Authenticate';
    button.onclick = () => { (window as any).__finishPayment(); frame.remove(); };
    frame.contentDocument!.body.appendChild(button);
    button.focus();
  });
  await page.frameLocator('#bank-authentication').getByRole('button', { name: 'Authenticate' }).click();
  await expect(sheet.getByRole('alert')).toHaveText('Declined for test');
  await expect(sheet.getByRole('button', { name: en.billingSheet.close, exact: true })).toBeEnabled();
});

test('existing subscription opens a confirmation sheet before requesting an upgrade', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state = await billingPage(page, 'active');
  state.catalog.push({ ...state.catalog[0], id: 'price_B', unit_amount: 2000, product: { name: 'Pro' } });
  await page.goto('/subscription');
  await page.getByRole('button', { name: en.subscription.upgrade, exact: true }).first().click();
  await page.getByRole('button', { name: en.subscription.selectPlan, exact: true }).click();
  await expect(page.locator('.checkout-sheet')).toBeVisible();
  await expect(page.locator('.checkout-sheet').getByRole('button', { name: en.billingSheet.confirmUpgrade })).toBeVisible();
  expect(state.operations.length).toBeGreaterThan(0);
  expect(state.operations.every(operation => operation === 'plans')).toBe(true);
  await page.locator('.checkout-sheet').getByRole('button', { name: en.billingSheet.close, exact: true }).click();
  await expect(page.getByRole('button', { name: en.subscription.selectPlan, exact: true })).toBeVisible();
});

test('token purchase from the sheet confirms payment, credits tokens and reports native success', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state = await billingPage(page, null);
  state.catalog = [{ id: 'price_tokens', unit_amount: 500, currency: 'usd', metadata: { tokens: '1000' }, product: { name: '1,000 tokens' } }];
  await page.addInitScript(() => {
    const w = window as any; w.__nativeMessages = [];
    w.ReactNativeWebView = { postMessage: (message: string) => w.__nativeMessages.push(JSON.parse(message)) };
  });
  await page.goto('/tokensai');
  await page.getByRole('button', { name: en.tokens.selectPackageBtn, exact: true }).click();
  await page.locator('.checkout-sheet #nameOnCard').fill('Test Customer');
  await page.locator('.checkout-sheet button[type=submit]').click();
  await expect.poll(() => page.evaluate(() => (window as any).__nativeMessages.some((message: any) => message.type === 'TOKENS_PURCHASE_SUCCESS' && message.tokens === 1000))).toBe(true);
  expect(state.operations.filter(operation => operation !== 'plans')).toEqual(['create_token_payment', 'configure_token_payment_method', 'credit_tokens']);
  expect(await page.evaluate(() => (window as any).__stripeCalls.confirm)).toBe(1);
});

test('native checkout delegates once, supports cancel/retry and never starts a parallel web charge', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state = await billingPage(page, null);
  await page.addInitScript(() => {
    const w = window as any;
    w.__BOXBIN_NATIVE_PAYMENTS__ = { version: 1 }; w.__nativeMessages = [];
    w.ReactNativeWebView = { postMessage: (message: string) => w.__nativeMessages.push(JSON.parse(message)) };
  });
  await page.goto('/billing');
  await page.getByRole('button', { name: en.subscription.selectPlan, exact: true }).click();
  const checkout = page.locator('[data-native-checkout]');
  await expect(checkout).toBeVisible();
  await expect(page.getByLabel('Test card')).toHaveCount(0);
  await checkout.getByRole('button', { name: en.nativePayments.continue, exact: true }).click();
  const requests = () => page.evaluate(() => (window as any).__nativeMessages.filter((message: any) => message.type === 'NATIVE_CHECKOUT_REQUEST'));
  await expect.poll(async () => (await requests()).length).toBe(1);
  const first = (await requests())[0];
  await page.evaluate(id => window.dispatchEvent(new CustomEvent('boxbin:native-payment-result', { detail: { requestId: id, status: 'canceled' } })), first.requestId);
  await checkout.locator('#nativeCoupon').fill('SAVE25');
  await checkout.getByRole('button', { name: en.nativePayments.continue, exact: true }).click();
  await expect.poll(async () => (await requests()).length).toBe(2);
  const second = (await requests())[1];
  expect(second).toMatchObject({ userId: owner, kind: 'subscription', priceId: 'price_A', couponCode: 'SAVE25' });
  expect(second).not.toHaveProperty('amount');
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('boxbin:native-payment-result', { detail: { requestId: 'unrelated', status: 'success' } })));
  await expect(checkout.getByRole('button')).toBeDisabled();
  await page.evaluate(id => window.dispatchEvent(new CustomEvent('boxbin:native-payment-result', { detail: { requestId: id, status: 'error', code: 'BILLING_PAYMENT_PENDING' } })), second.requestId);
  await expect(checkout.getByRole('alert')).toHaveText(en.nativePayments.pending);
  expect(state.operations.length).toBeGreaterThan(0);
  expect(state.operations.every(operation => operation === 'plans')).toBe(true);
});

test('web Apple Pay cancels without charging and retries token fulfillment on the same intent', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state = await billingPage(page, null); state.creditFailure = true;
  state.catalog = [{ id: 'price_tokens', unit_amount: 500, currency: 'usd', metadata: { tokens: '1000' }, product: { name: '1,000 tokens' } }];
  await page.addInitScript(() => { (window as any).__walletAvailable = true; (window as any).__walletCancel = true; });
  await page.goto('/tokensai');
  await page.getByRole('button', { name: en.tokens.selectPackageBtn, exact: true }).click();
  const wallet = page.getByRole('button', { name: 'Test Apple Pay' });
  await expect(wallet).toBeVisible();
  await wallet.click();
  expect(state.operations.every(op => op === 'plans')).toBe(true);
  await expect(page.locator('.checkout-sheet button[type=submit]')).toBeEnabled();
  await page.evaluate(() => { (window as any).__walletCancel = false; });
  await wallet.click();
  await expect(page.getByRole('alert')).toHaveText(en.records.creditPending);
  expect(state.requests.find(body => body.operation === 'create_token_payment')).toMatchObject({ packageId: 'price_tokens', expectedAmount: 500, expectedCurrency: 'usd' });
  expect(await page.evaluate(() => (window as any).__walletConfirmCalls)).toBe(1);
  expect(await page.evaluate(() => (window as any).__walletConfirmParams)).toMatchObject({ hasElements: true, redirect: 'if_required' });
  // Switching to card after an uncertain fulfillment must not charge again either.
  state.creditFailure = false;
  await page.locator('.checkout-sheet button[type=submit]').click();
  await expect(page).toHaveURL(/\/home$/);
  expect(state.operations.filter(op => op === 'create_token_payment')).toHaveLength(1);
  expect(state.operations.filter(op => op === 'credit_tokens')).toHaveLength(2);
});

test('web Apple Pay uses wallet billing details, discounted total and recurring merchant-token request', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state = await billingPage(page, null); state.syncFailure = true;
  state.coupon = { id: 'SAVE25', valid: true, percent_off: 25, duration: 'once', name: 'Save 25%' };
  await page.addInitScript(() => { (window as any).__walletAvailable = true; });
  await page.goto('/billing');
  await page.getByRole('button', { name: en.subscription.selectPlan, exact: true }).click();
  await page.locator('.checkout-sheet details summary, form details summary').first().click();
  await page.locator('#couponCode').fill('SAVE25');
  await page.getByRole('button', { name: en.subscription.checkout.apply, exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__walletElements?.amount)).toBe(750);
  await page.locator('.checkout-sheet-scroll').evaluate(element => { element.scrollTop = 0; });
  await page.screenshot({ path: info.outputPath('web-apple-pay-sheet.png'), animations: 'disabled' });
  await page.getByRole('button', { name: 'Test Apple Pay' }).click();
  await expect(page.getByRole('alert')).toHaveText(en.billingRecovery.syncPending);
  const request = state.requests.find(body => body.operation === 'create_subscription');
  expect(request).toMatchObject({ planId: 'price_A', couponId: 'SAVE25', paymentMethodId: 'pm_fixture', expectedAmount: 750, expectedCurrency: 'usd', billingDetails: {} });
  const agreement = await page.evaluate(() => (window as any).__walletResolved.applePay.recurringPaymentRequest);
  expect(agreement.regularBilling).toMatchObject({ amount: 1000, recurringPaymentIntervalUnit: 'month', recurringPaymentIntervalCount: 1 });
  expect(agreement.trialBilling.amount).toBe(750);
  expect(agreement.managementURL).toContain('/subscription');
  expect(await page.locator('#nameOnCard').inputValue()).toBe('');
  expect(await page.evaluate(() => (window as any).__walletConfirmParams)).toMatchObject({ paymentMethod: 'pm_fixture', redirect: 'if_required' });
  // Resume sync without requiring manual card/address fields or another wallet payment.
  state.syncFailure = false;
  await page.locator('.checkout-sheet button[type=submit]').click();
  await expect(page).toHaveURL(/\/home$/);
  expect(state.operations.filter(op => op === 'create_subscription')).toHaveLength(1);
  expect(state.operations.filter(op => op === 'sync_subscription')).toHaveLength(2);
});

test('web Apple Pay handles a zero first invoice with a SetupIntent and displays permanent discount', async ({ page }) => {
  const state = await billingPage(page, null); state.zeroInvoice = true; state.syncFailure = true;
  state.coupon = { id: 'FREE', valid: true, percent_off: 100, duration: 'forever' };
  await page.addInitScript(() => { (window as any).__walletAvailable = true; });
  await page.goto('/billing');
  await page.getByRole('button', { name: en.subscription.selectPlan, exact: true }).click();
  await page.locator('.checkout-sheet details summary, form details summary').first().click();
  await page.locator('#couponCode').fill('FREE');
  await page.getByRole('button', { name: en.subscription.checkout.apply, exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__walletElements?.amount)).toBe(0);
  await page.getByRole('button', { name: 'Test Apple Pay' }).click();
  await expect(page.getByRole('alert')).toHaveText(en.billingRecovery.syncPending);
  expect(await page.evaluate(() => (window as any).__walletSetupCalls)).toBe(1);
  expect(await page.evaluate(() => (window as any).__walletConfirmCalls || 0)).toBe(0);
  expect(await page.evaluate(() => (window as any).__walletResolved.applePay.recurringPaymentRequest.regularBilling.amount)).toBe(0);
});

test('web Apple Pay refuses an invoice with a different amount and retains card fallback', async ({ page }) => {
  await billingPage(page, null);
  await page.addInitScript(() => { (window as any).__walletAvailable = true; (window as any).__walletMismatch = true; });
  await page.goto('/billing');
  await page.getByRole('button', { name: en.subscription.selectPlan, exact: true }).click();
  await page.getByRole('button', { name: 'Test Apple Pay' }).click();
  await expect(page.getByRole('alert')).toHaveText(en.walletCheckout.offerChanged);
  expect(await page.evaluate(() => (window as any).__walletConfirmCalls || 0)).toBe(0);
  await expect(page.getByLabel('Test card')).toBeVisible();
});

const rememberedCard = { id: 'pm_saved', brand: 'visa', last4: '4242', expMonth: 12, expYear: 2030, name: 'Saved Customer', country: 'MX', postalCode: '01000' };

test('minimal card form does not save without consent and can forget an existing reusable card', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state = await billingPage(page, null); state.savedMethods = [rememberedCard];
  await page.goto('/billing');
  await page.getByRole('button', { name: en.subscription.selectPlan, exact: true }).click();
  await expect(page.locator('#savedPaymentMethod')).toHaveValue('pm_saved');
  await expect(page.getByLabel('Test card')).toHaveCount(0);
  await page.getByRole('button', { name: en.savedPayment.forget, exact: true }).click();
  await expect(page.getByLabel('Test card')).toBeVisible();
  await expect(page.locator('#savePaymentMethod')).not.toBeChecked();
  for (const id of ['firstName', 'lastName', 'address', 'city', 'state', 'zipCode', 'billingCountry']) await expect(page.locator(`#${id}`)).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('minimal-payment-form.png'), animations: 'disabled' });
  await page.locator('button[type=submit]').click();
  await expect(page).toHaveURL(/\/home$/);
  expect(state.requests.some(body => body.operation === 'remember_payment_method')).toBe(false);
  expect(state.requests.find(body => body.operation === 'create_subscription').billingDetails).toEqual({});
});

test('saving a paid token card requires explicit consent and failed save retries without a second charge', async ({ page }) => {
  const state = await billingPage(page, null); state.saveFailure = true;
  state.catalog = [{ id: 'price_tokens', unit_amount: 500, currency: 'usd', metadata: { tokens: '1000' }, product: { name: 'Tokens' } }];
  await page.goto('/tokensai');
  await page.getByRole('button', { name: en.tokens.selectPackageBtn, exact: true }).click();
  await expect(page.locator('#savePaymentMethod')).toBeEnabled();
  await expect(page.locator('#savePaymentMethod')).not.toBeChecked();
  await page.locator('#savePaymentMethod').check();
  await page.locator('button[type=submit]').click();
  await expect(page.getByRole('alert')).toHaveText(en.savedPayment.saveFailed);
  expect(state.requests.find(body => body.operation === 'configure_token_payment_method').savePaymentMethod).toBe(true);
  expect(state.requests.find(body => body.operation === 'remember_payment_method')).toMatchObject({ consent: true, paymentIntentId: 'pi_fixture' });
  expect(await page.evaluate(() => (window as any).__stripeCalls.confirm)).toBe(1);
  state.saveFailure = false;
  await page.locator('button[type=submit]').click();
  await expect(page).toHaveURL(/\/home$/);
  expect(state.operations.filter(op => op === 'create_token_payment')).toHaveLength(1);
  expect(state.operations.filter(op => op === 'configure_token_payment_method')).toHaveLength(1);
  expect(state.operations.filter(op => op === 'remember_payment_method')).toHaveLength(2);
});

test('a remembered card can buy a plan without collecting card details again', async ({ page }) => {
  const state = await billingPage(page, null); state.savedMethods = [rememberedCard]; state.syncFailure = true;
  await page.goto('/billing');
  await page.getByRole('button', { name: en.subscription.selectPlan, exact: true }).click();
  await expect(page.locator('#savedPaymentMethod')).toHaveValue('pm_saved');
  await expect(page.getByLabel('Test card')).toHaveCount(0);
  await page.locator('button[type=submit]').click();
  await expect(page.getByRole('alert')).toHaveText(en.billingRecovery.syncPending);
  expect(state.requests.find(body => body.operation === 'create_subscription')).toMatchObject({ paymentMethodId: 'pm_saved', savedPaymentMethodId: 'pm_saved' });
  expect(await page.evaluate(() => (window as any).__stripeCalls.create)).toBe(0);
  expect(await page.evaluate(() => (window as any).__cardConfirmMethod)).toBe('pm_saved');
});

test('native checkout forwards explicit save consent instead of opening before the choice', async ({ page }) => {
  await billingPage(page, null);
  await page.addInitScript(() => {
    const w = window as any; w.__nativeMessages = [];
    w.__BOXBIN_NATIVE_PAYMENTS__ = { version: 1, savedPaymentMethods: true };
    w.ReactNativeWebView = { postMessage: (message: string) => w.__nativeMessages.push(JSON.parse(message)) };
  });
  await page.goto('/billing');
  await page.getByRole('button', { name: en.subscription.selectPlan, exact: true }).click();
  await expect(page.locator('#savePaymentMethod')).toBeEnabled();
  expect(await page.evaluate(() => (window as any).__nativeMessages.filter((message: any) => message.type === 'NATIVE_CHECKOUT_REQUEST'))).toHaveLength(0);
  await page.locator('#savePaymentMethod').check();
  await page.getByRole('button', { name: en.nativePayments.continue, exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__nativeMessages.find((message: any) => message.type === 'NATIVE_CHECKOUT_REQUEST')?.savePaymentMethod)).toBe(true);
});

for (const code of ['BILLING_PAYMENTS_RESTRICTED', 'BILLING_RESTRICTIONS_UNAVAILABLE'] as const) {
  test(`iOS explains ${code} without falling back to an embedded charge`, async ({ page }) => {
    const state = await billingPage(page, null);
    await page.addInitScript(code => {
      const w = window as any;
      w.__BOXBIN_EXTERNAL_CHECKOUT__ = true;
      w.ReactNativeWebView = { postMessage: (message: string) => {
        const request = JSON.parse(message);
        if (request.type === 'EXTERNAL_CHECKOUT_REQUEST') window.dispatchEvent(new CustomEvent('boxbin:external-checkout-result', {
          detail: { requestId: request.requestId, status: 'error', code },
        }));
      } };
    }, code);
    await page.goto('/billing');
    await page.getByRole('button', { name: en.subscription.selectPlan, exact: true }).click();
    await expect(page.getByRole('alert')).toHaveText(code === 'BILLING_PAYMENTS_RESTRICTED' ? en.externalCheckout.paymentsRestricted : en.externalCheckout.restrictionsUnavailable);
    await expect(page.getByRole('button', { name: en.subscription.selectPlan, exact: true })).toBeEnabled();
    await expect(page.getByLabel('Test card')).toHaveCount(0);
    expect(state.operations).not.toContain('create_subscription');
  });
}

for (const kind of ['subscription', 'tokens'] as const) {
  test(`iOS ${kind} selects in WebView but opens external checkout without collecting or charging a card`, async ({ page }) => {
    const state = await billingPage(page, null);
    if (kind === 'tokens') state.catalog = [{ id: 'price_tokens', unit_amount: 500, currency: 'usd', metadata: { tokens: '1000' }, product: { name: 'Tokens' } }];
    await page.addInitScript(() => {
      const w = window as any; w.__externalRequests = [];
      w.__BOXBIN_EXTERNAL_CHECKOUT__ = true;
      w.__BOXBIN_NATIVE_PAYMENTS__ = { version: 1 }; // An older cached capability must not win.
      w.ReactNativeWebView = { postMessage: (message: string) => {
        const data = JSON.parse(message); w.__externalRequests.push(data);
        if (data.type === 'EXTERNAL_CHECKOUT_REQUEST') window.dispatchEvent(new CustomEvent('boxbin:external-checkout-result', { detail: { requestId: data.requestId, status: 'opened' } }));
      } };
    });
    await page.goto(kind === 'tokens' ? '/tokensai' : '/billing');
    await page.getByRole('button', { name: kind === 'tokens' ? en.tokens.selectPackageBtn : en.subscription.selectPlan, exact: true }).click();
    await expect(page.getByLabel('Test card')).toHaveCount(0);
    await expect(page.getByRole('button', { name: en.externalCheckout.continue })).toHaveCount(0);
    await expect(page.locator('.checkout-modal')).toHaveCount(0);
    const request = await page.evaluate(() => (window as any).__externalRequests.find((r: any) => r.type === 'EXTERNAL_CHECKOUT_REQUEST'));
    expect(request).toMatchObject({ kind, userId: owner, priceId: kind === 'tokens' ? 'price_tokens' : 'price_A' });
    expect(state.requests.every(r => ['plans', 'saved_payment_methods'].includes(r.operation))).toBe(true);
    expect(await page.evaluate(() => (window as any).__stripeCalls.confirm)).toBe(0);
  });
}

test('direct iOS package selection blocks repeated taps and can retry a failed browser launch', async ({ page }) => {
  const state = await billingPage(page, null);
  state.catalog = [{ id: 'price_tokens', unit_amount: 100, currency: 'usd', metadata: { tokens: '4000' }, product: { name: '4000 AI-Tokens' } }];
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    const w = window as any; w.__externalRequests = []; w.__BOXBIN_EXTERNAL_CHECKOUT__ = true;
    w.ReactNativeWebView = { postMessage(message: string) {
      const data = JSON.parse(message);
      if (data.type === 'EXTERNAL_CHECKOUT_REQUEST') w.__externalRequests.push(data);
    } };
  });
  await page.goto('/tokensai');
  const select = page.getByRole('button', { name: en.tokens.selectPackageBtn, exact: true });
  await select.click();
  await expect(select).toBeDisabled();
  await expect(page.locator('.checkout-modal')).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__externalRequests.length)).toBe(1);
  await page.evaluate(() => {
    const request = (window as any).__externalRequests[0];
    window.dispatchEvent(new CustomEvent('boxbin:external-checkout-result', { detail: { requestId: request.requestId, status: 'error' } }));
  });
  await expect(page.getByRole('alert')).toHaveText(en.externalCheckout.failed);
  await expect(select).toBeEnabled();
  await select.click();
  expect(await page.evaluate(() => (window as any).__externalRequests.length)).toBe(2);
  expect(state.operations.length).toBeGreaterThan(0);
  expect(state.operations.every(operation => operation === 'plans')).toBe(true);
});

test('iOS paid upgrade selection opens the selected tier in Safari without an embedded purchase sheet', async ({ page }) => {
  const state = await billingPage(page, 'active');
  state.catalog.push({ ...state.catalog[0], id: 'price_B', unit_amount: 2000, product: { name: 'Pro' } });
  await page.addInitScript(() => {
    const w = window as any; w.__externalRequests = []; w.__BOXBIN_EXTERNAL_CHECKOUT__ = true;
    w.ReactNativeWebView = { postMessage(message: string) {
      const data = JSON.parse(message);
      if (data.type === 'EXTERNAL_CHECKOUT_REQUEST') {
        w.__externalRequests.push(data);
        window.dispatchEvent(new CustomEvent('boxbin:external-checkout-result', { detail: { requestId: data.requestId, status: 'opened' } }));
      }
    } };
  });
  await page.goto('/subscription');
  await page.getByRole('button', { name: en.subscription.upgrade, exact: true }).first().click();
  await page.getByRole('button', { name: en.subscription.selectPlan, exact: true }).click();
  await expect(page.locator('.checkout-modal')).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__externalRequests)).toMatchObject([{ kind: 'manage', priceId: 'price_B', userId: owner }]);
  expect(state.operations).not.toContain('upgrade_subscription');
});

test('iOS free tokens stay in the app and still require an explicit claim', async ({ page }) => {
  const state = await billingPage(page, null);
  state.catalog = [{ id: 'price_free', unit_amount: 0, currency: 'usd', metadata: { tokens: '100' }, product: { name: 'Free tokens' } }];
  await page.addInitScript(() => {
    const w = window as any; w.__externalRequests = []; w.__BOXBIN_EXTERNAL_CHECKOUT__ = true;
    w.ReactNativeWebView = { postMessage(message: string) {
      const data = JSON.parse(message);
      if (data.type === 'EXTERNAL_CHECKOUT_REQUEST') w.__externalRequests.push(data);
    } };
  });
  await page.goto('/tokensai');
  await page.getByRole('button', { name: en.tokens.selectPackageBtn, exact: true }).click();
  await expect(page.getByRole('button', { name: en.tokens.getFreeTokens, exact: true })).toBeVisible();
  expect(await page.evaluate(() => (window as any).__externalRequests)).toEqual([]);
  expect(state.operations.every(operation => operation === 'plans')).toBe(true);
});

for (const kind of ['tokens', 'subscription'] as const) {
  test(`external ${kind} checkout X opens BoxBin directly without an intermediate return page`, async ({ page }) => {
    const state = await billingPage(page, null);
    if (kind === 'tokens') state.catalog = [{ id: 'price_tokens', unit_amount: 100, currency: 'usd', metadata: { tokens: '4000' }, product: { name: '4000 AI-Tokens' } }];
    await page.setViewportSize({ width: 390, height: 844 });
    // Replace only the OS navigation boundary; keep the real close handler and cleanup.
    await page.route('**/src/lib/externalCheckout.ts*', async route => {
      const response = await route.fetch();
      const source = await response.text();
      const navigation = /window\.location\.assign\(["']boxbin:\/\/billing-return["']\)/;
      expect(source).toMatch(navigation);
      await route.fulfill({ response, body: source.replace(navigation, "window.__appReturns.push('boxbin://billing-return')") });
    });
    await page.addInitScript(() => { (window as any).__appReturns = []; });
    await page.goto(`/app-checkout?kind=${kind}&price=${kind === 'tokens' ? 'price_tokens' : 'price_A'}&account=${owner}`);
    await expect(page.getByLabel('Test card')).toBeVisible();
    await expect(page.getByRole('link', { name: en.externalCheckout.return, exact: true })).toHaveCount(0);
    await page.evaluate(() => sessionStorage.setItem('boxbin-app-checkout', 'pending'));
    await page.getByRole('button', { name: en.billingSheet.close, exact: true }).click();
    expect(await page.evaluate(() => (window as any).__appReturns)).toEqual(['boxbin://billing-return']);
    expect(await page.evaluate(() => sessionStorage.getItem('boxbin-app-checkout'))).toBeNull();
    await expect(page).toHaveURL(/\/app-checkout\?/);
    expect(state.operations.every(operation => operation === 'plans')).toBe(true);
    expect(await page.evaluate(() => (window as any).__stripeCalls.confirm)).toBe(0);
  });
}

test('an older iOS binary cannot fall back to charging inside its WebView', async ({ page }) => {
  await billingPage(page, null);
  await page.addInitScript(() => {
    (window as any).ReactNativeWebView = { postMessage() {} };
    Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)' });
  });
  await page.goto('/billing');
  await page.getByRole('button', { name: en.subscription.selectPlan, exact: true }).click();
  await expect(page.getByLabel('Test card')).toHaveCount(0);
  await expect(page.getByRole('alert')).toHaveText(en.externalCheckout.updateRequired);
});

test('external checkout rejects a browser signed into a different account before displaying payment methods', async ({ page }) => {
  const state = await billingPage(page, null);
  await page.goto('/app-checkout?kind=subscription&price=price_A&account=other-account');
  await expect(page.getByRole('alert')).toHaveText(en.externalCheckout.wrongAccount);
  await expect(page.getByLabel('Test card')).toHaveCount(0);
  expect(state.operations).toEqual([]);
});

test('external checkout retains its selected product through login and the existing home OAuth callback', async ({ page }) => {
  await billingPage(page, null);
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('test-first-visit')) {
      for (const key of Object.keys(localStorage)) if (key.startsWith('sb-') && key.endsWith('-auth-token')) localStorage.removeItem(key);
      sessionStorage.setItem('test-first-visit', 'true');
    }
  });
  const path = `/app-checkout?kind=subscription&price=price_A&account=${owner}`;
  await page.goto(path);
  await expect(page.getByText(en.externalCheckout.signIn)).toBeVisible();
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('boxbin-app-checkout')!).url)).toBe(path);
  // The fixture establishes the signed-in session on the subsequent OAuth document.
  await page.goto('/home');
  await expect(page).toHaveURL(new RegExp('/app-checkout\\?kind=subscription'));
  await expect(page.getByLabel('Test card')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Starter' })).toBeVisible();
});

for (const width of [390, 1280]) {
  test(`legal documents preserve checkout and entered data in a separate tab (${width}px)`, async ({ page, context }, info) => {
    const state = await billingPage(page, null);
    state.catalog = [{ id: 'price_tokens', unit_amount: 500, currency: 'usd', metadata: { tokens: '1000' }, product: { name: 'Tokens' } }];
    await context.route('https://boxbin.io/privacy-policy/', route => route.fulfill({ contentType: 'text/html', body: '<h1>Privacy document</h1>' }));
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/app-checkout?kind=tokens&price=price_tokens&account=${owner}`);
    await page.locator('#nameOnCard').fill('Test Buyer');
    const legal = page.locator('[data-billing-legal]');
    await expect(legal.getByRole('link')).toHaveCount(2);
    await expect(legal.locator('summary')).toHaveCount(0);
    const buy = page.locator('form button[type="submit"]');
    const buyBox = await buy.boundingBox(), legalBox = await legal.boundingBox();
    expect(legalBox!.y).toBeGreaterThanOrEqual(buyBox!.y + buyBox!.height);
    await expect(legal.getByRole('link', { name: en.billingLegal.termsShort })).toHaveAttribute('href', 'https://www.apple.com/legal/internet-services/itunes/dev/stdeula/');
    await page.screenshot({ path: info.outputPath('legal-documents.png'), fullPage: true });
    const popupPromise = page.waitForEvent('popup');
    await legal.getByRole('link', { name: en.billingLegal.privacyShort }).click();
    const popup = await popupPromise;
    await expect(popup.getByRole('heading')).toHaveText('Privacy document');
    expect(await popup.evaluate(() => window.opener)).toBeNull();
    await popup.close();
    await expect(page).toHaveURL(/app-checkout\?kind=tokens/);
    await expect(page.locator('#nameOnCard')).toHaveValue('Test Buyer');
    await expect(page.getByLabel('Test card')).toBeVisible();
    expect(state.operations).not.toContain('create_token_payment');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}

test('legal reader requests preserve iOS checkout and report reader errors without navigation', async ({ page }) => {
  const state = await billingPage(page, 'past_due');
  await page.addInitScript(() => {
    const w = window as any; w.__legalRequests = [];
    w.__BOXBIN_EXTERNAL_CHECKOUT__ = true; w.__BOXBIN_LEGAL_READER__ = true;
    w.ReactNativeWebView = { postMessage(message: string) {
      const request = JSON.parse(message);
      if (request.type === 'OPEN_LEGAL_DOCUMENT') {
        w.__legalRequests.push(request);
        window.dispatchEvent(new CustomEvent('boxbin:legal-document-result', { detail: { requestId: request.requestId, status: 'error' } }));
      }
    } };
  });
  await page.goto('/subscription');
  await page.getByRole('button', { name: en.billingRecovery.updateCard, exact: true }).first().click();
  const legal = page.locator('[data-billing-legal]');
  await legal.getByRole('link', { name: en.billingLegal.privacyShort }).click();
  await expect(legal.getByRole('alert')).toHaveText(en.billingLegal.failed);
  await expect(page).toHaveURL(/\/subscription$/);
  await expect(page.getByRole('button', { name: en.externalCheckout.continue })).toBeVisible();
  const requests = await page.evaluate(() => (window as any).__legalRequests);
  expect(requests).toHaveLength(1);
  expect(Object.keys(requests[0]).sort()).toEqual(['document', 'requestId', 'type']);
  expect(requests[0].document).toBe('privacy');
  expect(state.operations).not.toContain('create_subscription');
});

test('external token checkout returns only after server credit, preserving one payment across retry', async ({ page }, info) => {
  const state = await billingPage(page, null); state.creditFailure = true;
  state.catalog = [{ id: 'price_tokens', unit_amount: 500, currency: 'usd', metadata: { tokens: '1000' }, product: { name: 'Tokens' } }];
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/app-checkout?kind=tokens&price=price_tokens&account=${owner}`);
  await expect(page.getByLabel('Test card')).toBeVisible();
  await page.screenshot({ path: info.outputPath('safari-boxbin-checkout.png'), fullPage: true });
  await page.locator('button[type=submit]').click();
  await expect(page.getByRole('alert')).toHaveText(en.records.creditPending);
  await expect(page).toHaveURL(/app-checkout/);
  state.creditFailure = false;
  await page.locator('button[type=submit]').click();
  await expect(page).toHaveURL(/\/checkout-return$/);
  await expect(page.getByRole('link', { name: en.externalCheckout.return })).toHaveAttribute('href', 'boxbin://billing-return');
  expect(state.operations.filter(op => op === 'create_token_payment')).toHaveLength(1);
});

test('iOS payment recovery opens the browser and never creates a SetupIntent inside the WebView', async ({ page }) => {
  const state = await billingPage(page, 'past_due');
  await page.addInitScript(() => { (window as any).__BOXBIN_EXTERNAL_CHECKOUT__ = true; (window as any).ReactNativeWebView = { postMessage() {} }; });
  await page.goto('/subscription');
  await page.getByRole('button', { name: en.billingRecovery.updateCard, exact: true }).first().click();
  await expect(page.getByRole('button', { name: en.externalCheckout.continue })).toBeVisible();
  await expect(page.getByLabel('Test card')).toHaveCount(0);
  expect(state.operations).not.toContain('setup_payment_method');
});


test('external plan upgrade preserves the selected tier and waits for explicit browser confirmation', async ({ page }) => {
  const state = await billingPage(page, 'active');
  state.catalog.push({ ...state.catalog[0], id: 'price_B', unit_amount: 2000, product: { name: 'Pro' } });
  await page.goto(`/app-checkout?kind=manage&price=price_B&account=${owner}`);
  await expect(page.getByRole('button', { name: en.billingSheet.confirmUpgrade, exact: true })).toBeVisible();
  expect(state.operations).not.toContain('upgrade_subscription');
  expect(await page.evaluate(() => (window as any).__stripeCalls.confirm)).toBe(0);
});

for (const previousAccount of ['none', 'other']) {
  test(`temporary checkout handoff signs in the app account with ${previousAccount} browser session`, async ({ page }) => {
    const state = await billingPage(page, null);
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const access = `${Buffer.from('{}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: owner, role: 'authenticated', exp })).toString('base64url')}.handoff`;
    await page.addInitScript(previous => {
      for (const key of Object.keys(localStorage).filter(key => /^sb-.*-auth-token$/.test(key))) {
        if (previous === 'none') localStorage.removeItem(key);
        else { const session = JSON.parse(localStorage.getItem(key)!); session.user.id = '22222222-2222-4222-8222-222222222222'; localStorage.setItem(key, JSON.stringify(session)); }
      }
    }, previousAccount);
    let consumed = 0;
    await page.route('**/functions/v1/boxbin-checkout-handoff', async route => {
      consumed++;
      expect(route.request().postDataJSON()).toEqual({ operation: 'consume', code: 'a'.repeat(64), checkout: { kind: 'subscription', account: owner, priceId: 'price_A' } });
      await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ checkout: { kind: 'subscription', account: owner, priceId: 'price_A' }, session: { userId: owner, access_token: access, refresh_token: 'handoff-browser-refresh' } }) });
    });
    await page.goto(`/app-checkout?kind=subscription&account=${owner}&price=price_A#checkout_code=${'a'.repeat(64)}`);
    await expect(page.getByLabel('Test card')).toBeVisible();
    await expect(page.getByText(en.externalCheckout.signIn, { exact: true })).toHaveCount(0);
    expect(new URL(page.url()).hash).toBe('');
    expect(consumed).toBe(1);
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem(Object.keys(localStorage).find(key => /^sb-.*-auth-token$/.test(key))!)!).user.id)).toBe(owner);
    expect(state.operations).not.toContain('create_subscription');
  });
}

test('expired handoff keeps checkout blocked and directs back to the app for a new code', async ({ page }) => {
  const state = await billingPage(page, null);
  await page.route('**/functions/v1/boxbin-checkout-handoff', route => route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ code: 'HANDOFF_EXPIRED' }) }));
  await page.goto(`/app-checkout?kind=subscription&account=${owner}&price=price_A#checkout_code=${'b'.repeat(64)}`);
  await expect(page.getByRole('alert')).toHaveText(en.externalCheckout.handoffExpired);
  await expect(page.getByLabel('Test card')).toHaveCount(0);
  expect(new URL(page.url()).hash).toBe('');
  expect(state.operations).not.toContain('create_subscription');
});

test('iOS continue is followed directly by exactly Terms and Privacy links', async ({ page }, info) => {
  await billingPage(page, 'past_due');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => { const w = window as any; w.__BOXBIN_EXTERNAL_CHECKOUT__ = true; w.ReactNativeWebView = { postMessage() {} }; });
  await page.goto('/subscription');
  await page.getByRole('button', { name: en.billingRecovery.updateCard, exact: true }).first().click();
  const section = page.locator('[data-external-checkout]');
  await expect(section.getByRole('button', { name: 'Continue', exact: true })).toBeVisible();
  await expect(section.getByRole('link')).toHaveCount(2);
  await expect(section.getByRole('link', { name: en.billingLegal.termsShort, exact: true })).toBeVisible();
  await expect(section.getByRole('link', { name: 'Privacy', exact: true })).toBeVisible();
  await expect(section.locator('summary')).toHaveCount(0);
  const button = await section.getByRole('button', { name: 'Continue', exact: true }).boundingBox();
  const legal = await section.locator('[data-billing-legal]').boundingBox();
  expect(legal!.y).toBeGreaterThanOrEqual(button!.y + button!.height);
  await page.screenshot({ path: info.outputPath('continue-terms-privacy.png'), fullPage: true });
});

for (const native of [false, true]) {
  test(`call token link selects the exact package once (${native ? 'iOS' : 'browser'})`, async ({ page }, info) => {
    const state = await billingPage(page, null);
    state.catalog = [
      { id: 'price_small', unit_amount: 100, currency: 'usd', metadata: { tokens: '4000' }, product: { name: 'Small token pack' } },
      { id: 'price_large', unit_amount: 300, currency: 'usd', metadata: { tokens: '15000' }, product: { name: 'Large token pack' } },
    ];
    await page.setViewportSize({ width: 390, height: 844 });
    if (native) await page.addInitScript(() => {
      const w = window as any; w.__externalRequests = []; w.__BOXBIN_EXTERNAL_CHECKOUT__ = true;
      w.ReactNativeWebView = { postMessage: (message: string) => {
        const data = JSON.parse(message);
        if (data.type === 'EXTERNAL_CHECKOUT_REQUEST') {
          w.__externalRequests.push(data);
          window.dispatchEvent(new CustomEvent('boxbin:external-checkout-result', { detail: { requestId: data.requestId, status: 'opened' } }));
        }
      } };
    });
    await page.goto('/tokens-ai?price=price_large');
    // Ordinary browsers also run the initial brand intro before mounting routes.
    await expect(page).toHaveURL(/\/tokens-ai$/, { timeout: 15000 });
    if (native) {
      const selected = page.locator('[data-offer-id="price_large"]');
      await expect(selected).toHaveAttribute('data-selected', 'true');
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(selected.getByRole('button', { name: en.externalCheckout.continue, exact: true })).toBeInViewport();
      expect(await page.evaluate(() => (window as any).__externalRequests.length)).toBe(0);
      await page.screenshot({ path: info.outputPath('webview-preselected-token-pack.png') });
      await page.setViewportSize({ width: 844, height: 390 });
      await expect(selected).toHaveAttribute('data-selected', 'true');
      expect(await page.evaluate(() => (window as any).__externalRequests.length)).toBe(0);
      await selected.getByRole('button', { name: en.externalCheckout.continue, exact: true }).click();
      await expect.poll(() => page.evaluate(() => (window as any).__externalRequests.length)).toBe(1);
      expect(await page.evaluate(() => (window as any).__externalRequests[0])).toMatchObject({ kind: 'tokens', priceId: 'price_large', userId: owner });
      await expect(page.getByLabel('Test card')).toHaveCount(0);
    } else {
      await expect(page.getByRole('dialog')).toBeVisible();
      await expect(page.getByRole('dialog').getByText('Large token pack', { exact: true }).first()).toBeVisible();
      await expect(page.getByLabel('Test card')).toBeVisible();
      await page.getByRole('button', { name: en.billingSheet.close, exact: true }).click();
      await expect(page.getByRole('dialog')).toHaveCount(0);
    }
    expect(state.requests.every(r => ['plans', 'saved_payment_methods'].includes(r.operation))).toBe(true);
    expect(await page.evaluate(() => (window as any).__stripeCalls.confirm)).toBe(0);
    await page.reload();
    // Reload plays the browser intro again before the catalog can load.
    await expect(page.getByRole('button', { name: en.tokens.selectPackageBtn, exact: true })).toHaveCount(2, { timeout: 15000 });
    await expect(page.getByRole('dialog')).toHaveCount(0);
    if (native) expect(await page.evaluate(() => (window as any).__externalRequests.length)).toBe(0);
  });
}

test('call token link rejects an unavailable package without starting a payment', async ({ page }) => {
  const state = await billingPage(page, null);
  state.catalog = [{ id: 'price_small', unit_amount: 100, currency: 'usd', metadata: { tokens: '4000' }, product: { name: 'Small token pack' } }];
  await page.goto('/tokens-ai?price=price_removed');
  await expect(page).toHaveURL(/\/tokens-ai$/);
  await expect(page.getByText(en.walletCheckout.offerChanged, { exact: true })).toBeVisible();
  await expect(page.getByLabel('Test card')).toHaveCount(0);
  expect(state.operations.length).toBeGreaterThan(0);
  expect(state.operations.every(operation => operation === 'plans')).toBe(true);
});

for (const kind of ['subscription', 'tokens'] as const) {
  test(`Pixel native ${kind}: summary, optional save, open error and cancel`, async ({ page }, info) => {
    await page.setViewportSize({ width: 412, height: 915 });
    const state = await billingPage(page, kind === 'subscription' ? 'active' : null);
    if (kind === 'subscription') {
      state.catalog = [{ ...state.catalog[0], id: 'price_B', unit_amount: 2000, product: { name: 'Pro' } }];
      await page.route('**/rest/v1/subscriptions*', route => {
        const sub = { id: 'local_sub', userId: owner, status: 'active', planId: 'price_A', stripeSubscriptionId: null };
        return route.fulfill({ contentType: 'application/json', body: JSON.stringify(route.request().headers().accept?.includes('vnd.pgrst.object') ? sub : [sub]) });
      });
    } else {
      state.catalog = [{ id: 'price_tokens', unit_amount: 100, currency: 'usd', metadata: { tokens: '4000' }, product: { name: '4,000 AI Tokens' } }];
    }
    await page.addInitScript(() => {
      const w = window as any; w.__nativeMessages = [];
      w.__BOXBIN_NATIVE_PAYMENTS__ = { version: 1, savedPaymentMethods: true };
      w.ReactNativeWebView = { postMessage: (message: string) => w.__nativeMessages.push(JSON.parse(message)) };
    });
    await page.goto(kind === 'subscription' ? '/subscription' : '/tokensai');
    if (kind === 'subscription') await page.getByRole('button', { name: en.subscription.upgrade, exact: true }).first().click();
    await page.getByRole('button', { name: kind === 'subscription' ? en.subscription.selectPlan : en.tokens.selectPackageBtn, exact: true }).click();
    const checkout = page.locator('.checkout-sheet');
    await expect(checkout.locator('.checkout-purchase-summary')).toBeVisible();
    await expect(checkout.locator('#savePaymentMethod')).not.toBeChecked();
    const pay = checkout.locator('[data-checkout-primary]');
    await expect(pay).toHaveCSS('background-color', 'rgb(121, 213, 177)');
    await page.screenshot({ path: info.outputPath(`pixel-${kind}.png`), animations: 'disabled' });
    await pay.click();
    const requests = () => page.evaluate(() => (window as any).__nativeMessages.filter((m: any) => m.type === 'NATIVE_CHECKOUT_REQUEST'));
    await expect.poll(async () => (await requests()).length).toBe(1);
    expect((await requests())[0].savePaymentMethod).toBe(false);
    await page.evaluate(id => window.dispatchEvent(new CustomEvent('boxbin:native-payment-result', { detail: { requestId: id, status: 'error', code: 'NATIVE_PAYMENT_OPEN_FAILED' } })), (await requests())[0].requestId);
    await expect(checkout.getByRole('alert')).toHaveText(en.nativePayments.openFailed);
    await pay.click();
    await expect.poll(async () => (await requests()).length).toBe(2);
    await page.evaluate(id => window.dispatchEvent(new CustomEvent('boxbin:native-payment-result', { detail: { requestId: id, status: 'canceled' } })), (await requests())[1].requestId);
    await expect(checkout.getByRole('alert')).toHaveCount(0);
    await expect(pay).toBeEnabled();
    await checkout.getByRole('button', { name: en.billingSheet.close, exact: true }).click();
    await expect(checkout).toHaveCount(0);
    expect(state.operations.every(op => op === 'plans')).toBe(true);
  });
}

for (const kind of ['subscription', 'tokens'] as const) {
  test(`app language overrides web English and updates a mounted ${kind} checkout`, async ({ page }, info) => {
    const es = JSON.parse(readFileSync('src/locales/es/translation.json', 'utf8'));
    await page.setViewportSize({ width: 412, height: 915 });
    const state = await billingPage(page, kind === 'subscription' ? 'active' : null);
    if (kind === 'subscription') {
      state.catalog = [{ ...state.catalog[0], id: 'price_B', unit_amount: 2000, product: { name: 'Pro' } }];
      await page.route('**/rest/v1/subscriptions*', route => {
        const sub = { id: 'local_sub', userId: owner, status: 'active', planId: 'price_A', stripeSubscriptionId: null };
        return route.fulfill({ contentType: 'application/json', body: JSON.stringify(route.request().headers().accept?.includes('vnd.pgrst.object') ? sub : [sub]) });
      });
    } else state.catalog = [{ id: 'price_tokens', unit_amount: 100, currency: 'usd', metadata: { tokens: '4000' }, product: { name: '4,000 AI Tokens' } }];
    await page.addInitScript(() => {
      const w = window as any;
      localStorage.setItem('lang', 'en');
      w.__BOXBIN_APP_LANGUAGE__ = 'es';
      w.__BOXBIN_NATIVE_PAYMENTS__ = { version: 1, savedPaymentMethods: true };
      w.ReactNativeWebView = { postMessage() {} };
    });
    await page.goto(kind === 'subscription' ? '/subscription' : '/tokensai');
    await expect(page.locator('html')).toHaveAttribute('lang', 'es');
    if (kind === 'subscription') {
      await expect(page.getByText(es.subscriptionDetails.currentTier, { exact: true })).toBeVisible();
      await expect(page.getByText('Current Tier', { exact: true })).toHaveCount(0);
      await page.getByRole('button', { name: es.subscription.upgrade, exact: true }).first().click();
    }
    await page.getByRole('button', { name: kind === 'subscription' ? es.subscription.selectPlan : es.tokens.selectPackageBtn, exact: true }).click();
    const checkout = page.locator('.checkout-sheet');
    await expect(checkout.locator('[data-checkout-primary]')).toHaveText(es.nativePayments.continue);
    await expect(checkout.getByText(es.savedPayment.save, { exact: false })).toBeVisible();
    await page.screenshot({ path: info.outputPath(`pixel-${kind}-spanish.png`), animations: 'disabled' });
    await page.evaluate(() => { (window as any).__BOXBIN_APP_LANGUAGE__ = 'en'; window.dispatchEvent(new Event('boxbin:language-changed')); });
    await expect(checkout.locator('[data-checkout-primary]')).toHaveText(en.nativePayments.continue);
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    // Reproduce Android delivering the language event before the bridge is
    // exposed. There is deliberately no second language event.
    await page.evaluate(() => {
      const w = window as any;
      const bridge = w.ReactNativeWebView;
      delete w.ReactNativeWebView;
      w.__BOXBIN_APP_LANGUAGE__ = 'es-MX';
      window.dispatchEvent(new Event('boxbin:language-changed'));
      setTimeout(() => { w.ReactNativeWebView = bridge; }, 300);
    });
    await expect(checkout.locator('[data-checkout-primary]')).toHaveText(es.nativePayments.continue);
    await expect(checkout.getByText(es.savedPayment.save, { exact: false })).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem('lang'))).toBe('es');
    expect(state.operations.every(op => op === 'plans')).toBe(true);
  });
}

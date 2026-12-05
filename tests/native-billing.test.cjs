const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadTS, A, B } = require('./helpers/runtime.cjs');

function fixture(kind = 'subscription') {
  const calls = [], writes = [];
  const price = { id: 'price_A', active: true, livemode: false, unit_amount: 1000, currency: 'usd',
    ...(kind === 'subscription' ? { recurring: { interval: 'month', interval_count: 1 } } : {}),
    product: { id: 'prod_A', active: true, name: 'BoxBin', metadata: kind === 'subscription' ? { bins: '20', items: '100' } : { tokens: '1000' } } };
  const setup = { id: 'seti_A', status: 'succeeded', payment_method: 'pm_A', metadata: { actor: A, purpose: 'boxbin_native_subscription', planId: 'price_A', couponId: '', quotedAmount: '1000', quotedCurrency: 'usd' } };
  const coupon = { id: 'coupon_A', valid: true, percent_off: 25, currency: 'usd' };
  const db = {
    from: () => ({ select: () => ({ eq: () => ({ limit: async () => ({ data: [] }) }) }) }),
    rpc: async (name, args) => {
      writes.push({ name, args });
      if (name === 'billing_reserve_checkout') return { data: { id: 'checkout_A', createdAt: new Date().toISOString(), payload: args.p_data } };
      return { data: true };
    },
  };
  const api = loadTS('supabase/functions/_shared/billing-server.ts', { 'https://esm.sh/@supabase/supabase-js@2.109.0': { createClient: () => db } }, {
    Deno: { env: { get: () => 'sk_test_fixture' }, serve() {} },
    fetch: async (url, options) => {
      const path = new URL(url).pathname.replace('/v1/', '');
      const body = new URLSearchParams(options.body || ''); calls.push({ path, method: options.method, body, headers: options.headers });
      if (path.startsWith('prices/')) return Response.json(price);
      if (path.startsWith('coupons/')) return Response.json(coupon);
      if (path === 'setup_intents') return Response.json({ id: 'seti_A', client_secret: 'setup_secret' });
      if (path === 'setup_intents/seti_A') return Response.json(setup);
      if (path === 'payment_intents') return Response.json({ id: 'pi_A', client_secret: 'payment_secret' });
      if (path === 'customers') return Response.json({ id: 'cus_A' });
      if (path === 'payment_methods/pm_A') return Response.json({ id: 'pm_A', billing_details: { name: 'Test', address: { country: 'MX' } } });
      if (path === 'payment_methods/pm_A/attach') return Response.json({ id: 'pm_A' });
      if (path === 'subscriptions' || path === 'subscriptions/sub_A') return Response.json({ id: 'sub_A', discount: calls.find(call => call.path === 'subscriptions')?.body.get('coupon') ? { coupon } : undefined, metadata: { actor: A }, status: 'incomplete', customer: 'cus_A', items: { data: [{ price }] }, default_payment_method: 'pm_A', latest_invoice: { amount_due: 1000, payment_intent: { status: 'requires_action', client_secret: 'invoice_secret' } } });
      throw Error('Unexpected Stripe request: ' + path);
    },
  });
  return { api, calls, writes, price, setup, coupon, ctx: { actor: A, owner: A, db } };
}

test('native token preparation uses catalog amount and the existing idempotent payment operation', async () => {
  const f = fixture('tokens');
  const result = await f.api.billingOperation(f.ctx, { operation: 'prepare_native_checkout', kind: 'tokens', priceId: 'price_A', requestId: 'req_A', amount: 1, tokens: 9999 });
  assert.equal(result.amount, 1000);
  assert.equal(result.paymentIntentId, 'pi_A');
  const intent = f.calls.find(call => call.path === 'payment_intents');
  assert.equal(intent.body.get('amount'), '1000');
  assert.equal(intent.body.get('metadata[tokens]'), '1000');
  assert.equal(intent.headers['Idempotency-Key'], `tokens:${A}:req_A`);
});

test('opening native subscription checkout creates only a setup, with validated coupon and ownership', async () => {
  const f = fixture();
  const result = await f.api.billingOperation(f.ctx, { operation: 'prepare_native_checkout', kind: 'subscription', priceId: 'price_A', requestId: 'req_A', couponCode: 'coupon_A' });
  assert.equal(result.amount, 750);
  assert.equal(result.originalAmount, 1000);
  const setup = f.calls.find(call => call.path === 'setup_intents');
  assert.equal(setup.body.get('metadata[actor]'), A);
  assert.equal(setup.body.get('metadata[quotedAmount]'), '750');
  assert.equal(setup.body.get('metadata[planId]'), 'price_A');
  assert.equal(setup.headers['Idempotency-Key'], `native-setup:${A}:req_A`);
  assert.equal(f.calls.some(call => call.path === 'subscriptions' || call.path === 'payment_intents'), false);
});

test('native completion rejects unconfirmed, foreign or mismatched setup intents before creating a subscription', async () => {
  for (const alter of [s => { s.status = 'requires_payment_method'; }, s => { s.metadata.actor = B; }, s => { s.metadata.purpose = 'other'; }, s => { s.metadata.quotedAmount = '1'; }]) {
    const f = fixture(); alter(f.setup);
    await assert.rejects(() => f.api.billingOperation(f.ctx, { operation: 'complete_native_subscription', setupIntentId: 'seti_A' }), /BILLING_FORBIDDEN|BILLING_OFFER_CHANGED/);
    assert.equal(f.calls.some(call => call.path === 'subscriptions'), false);
  }
});

test('verified native setup enters the existing locked subscription checkout using server-bound plan and card', async () => {
  const f = fixture();
  const result = await f.api.billingOperation(f.ctx, { operation: 'complete_native_subscription', setupIntentId: 'seti_A', planId: 'price_forged', paymentMethodId: 'pm_forged', amount: 1 });
  assert.equal(result.subscriptionId, 'sub_A');
  assert.equal(result.paymentMethodId, 'pm_A');
  assert.equal(result.clientSecret, 'invoice_secret');
  const sub = f.calls.find(call => call.path === 'subscriptions');
  assert.equal(sub.body.get('items[0][price]'), 'price_A');
  assert.equal(sub.body.get('default_payment_method'), 'pm_A');
  const locks = f.writes.filter(write => write.name === 'billing_checkout_lock');
  assert.equal(locks.length, 2);
  assert.equal(locks[1].args.p_release, true);
});

test('wallet totals must match server prices before creating a charge or subscription', async () => {
  for (const kind of ['tokens', 'subscription']) {
    for (const expected of [{ expectedAmount: 1, expectedCurrency: 'usd' }, { expectedAmount: 1000, expectedCurrency: 'eur' }]) {
      const f = fixture(kind);
      const body = kind === 'tokens' ? { operation: 'create_token_payment', packageId: 'price_A', requestId: 'req_A' }
        : { operation: 'create_subscription', planId: 'price_A', paymentMethodId: 'pm_A' };
      await assert.rejects(() => f.api.billingOperation(f.ctx, { ...body, ...expected }), /BILLING_OFFER_CHANGED/);
      assert.equal(f.calls.some(call => call.path === 'subscriptions' || call.path === 'payment_intents'), false);
    }
  }
});

test('wallet subscription validates its discounted total while preserving the server coupon', async () => {
  const f = fixture();
  await f.api.billingOperation(f.ctx, { operation: 'create_subscription', planId: 'price_A', paymentMethodId: 'pm_A', couponId: 'coupon_A', expectedAmount: 750, expectedCurrency: 'usd' });
  const sub = f.calls.find(call => call.path === 'subscriptions');
  assert.equal(sub.body.get('coupon'), 'coupon_A');
  assert.equal(sub.body.get('items[0][price]'), 'price_A');
});

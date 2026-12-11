const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { loadTS, fixture: database, A, B } = require('./helpers/runtime.cjs');

function fixture() {
  const calls = [], local = [], customers = new Map([[A, ['cus_A']], [B, ['cus_B']]]);
  const method = { id: 'pm_A', type: 'card', customer: 'cus_A', metadata: {}, card: { brand: 'visa', last4: '4242', exp_month: 12, exp_year: 2030, fingerprint: 'private' }, billing_details: { name: 'Test Customer', email: 'private@example.test', address: { line1: 'Private address', country: 'MX', postal_code: '01000' } } };
  const foreign = { ...structuredClone(method), id: 'pm_B', customer: 'cus_B', metadata: { boxbin_saved_actor: B } };
  const intent = { id: 'pi_A', status: 'succeeded', customer: 'cus_A', payment_method: 'pm_A', setup_future_usage: 'on_session', metadata: { actor: A, purpose: 'boxbin_tokens', boxbin_save_requested: 'true' } };
  const sub = { id: 'sub_A', status: 'active', customer: 'cus_A', metadata: { actor: A }, default_payment_method: 'pm_A', items: { data: [{ price: { id: 'price_A' } }] }, latest_invoice: { amount_due: 500, payment_intent: { status: 'succeeded', client_secret: 'secret' } } };
  const db = { rpc: async (name, args) => {
    if (name === 'billing_payment_customers_for_actor') return { data: customers.get(args.p_actor) || [] };
    if (name === 'billing_reserve_payment_customer') return { data: { id: 'reservation_A', customerId: customers.get(args.p_actor)?.[0] || null } };
    if (name === 'billing_link_payment_customer') {
      if ([...customers].some(([actor, ids]) => actor !== args.p_actor && ids.includes(args.p_customer))) return { error: { code: 'forbidden' } };
      customers.set(args.p_actor, [...new Set([...(customers.get(args.p_actor) || []), args.p_customer])]); return { data: args.p_customer };
    }
    if (name === 'billing_reserve_checkout') return { data: { id: 'checkout_A', createdAt: new Date().toISOString(), payload: args.p_data } };
    return { data: true };
  }, from: () => ({ select: () => ({ eq: () => ({ limit: async () => ({ data: local }) }) }) }) };
  const api = loadTS('supabase/functions/_shared/billing-server.ts', { 'https://esm.sh/@supabase/supabase-js@2.109.0': { createClient: () => db } }, {
    Deno: { env: { get: () => 'sk_test_fixture' }, serve() {} },
    fetch: async (url, options) => {
      const parsed = new URL(url), path = parsed.pathname.replace('/v1/', ''), body = new URLSearchParams(options.body);
      calls.push({ path, method: options.method, body, headers: options.headers });
      if (path === 'payment_methods') return Response.json({ data: [method, foreign], has_more: false });
      if (path === 'payment_methods/pm_A' || path === 'payment_methods/pm_B') {
        const pm = path.endsWith('pm_A') ? method : foreign;
        if (options.method === 'POST') {
          for (const [key, value] of body) if (key.startsWith('metadata[')) pm.metadata[key.slice(9, -1)] = value;
          pm.allow_redisplay = body.get('allow_redisplay');
        }
        return Response.json(pm);
      }
      if (path === 'payment_intents/pi_A') {
        if (options.method === 'POST') {
          if (body.has('customer')) {
            if (!body.get('customer')) return Response.json({ error: { type: 'invalid_request_error' } }, { status: 400 });
            intent.customer = body.get('customer');
          }
          if (body.has('setup_future_usage')) intent.setup_future_usage = body.get('setup_future_usage');
          intent.metadata.boxbin_save_requested = body.get('metadata[boxbin_save_requested]');
        }
        return Response.json(intent);
      }
      if (path === 'subscriptions/sub_A' || path === 'subscriptions') return Response.json(sub);
      if (path === 'prices/price_A') return Response.json({ id: 'price_A', active: true, unit_amount: 500, currency: 'usd', recurring: { interval: 'month' }, product: { id: 'prod_A', active: true, metadata: { bins: '10' } } });
      if (path === 'customers') return Response.json({ id: 'cus_new' });
      throw Error('Unexpected Stripe call: ' + path);
    },
  });
  return { api, calls, local, customers, method, foreign, intent, sub, ctx: { actor: A, owner: A, db } };
}

test('only an explicit save after verified payment makes a card reusable; response excludes private details', async () => {
  const f = fixture();
  assert.equal((await f.api.billingOperation(f.ctx, { operation: 'saved_payment_methods' })).methods.length, 0);
  await assert.rejects(() => f.api.billingOperation(f.ctx, { operation: 'remember_payment_method', paymentIntentId: 'pi_A', consent: false }), /BILLING_CONSENT_REQUIRED/);
  await f.api.billingOperation(f.ctx, { operation: 'remember_payment_method', paymentIntentId: 'pi_A', consent: true });
  const result = await f.api.billingOperation(f.ctx, { operation: 'saved_payment_methods' });
  assert.equal(result.methods.length, 1); assert.equal(result.methods[0].last4, '4242');
  assert.equal(result.methods[0].name, 'Test Customer');
  assert.equal(JSON.stringify(result).includes('Private address'), false); assert.equal(JSON.stringify(result).includes('fingerprint'), false);
  assert.equal(f.method.metadata.boxbin_saved_actor, A); assert.equal(f.method.allow_redisplay, 'always');
});

test('foreign cards, foreign receipts, unconfirmed payments and non-consented payments cannot be saved or reused', async () => {
  for (const change of [f => { f.intent.metadata.actor = B; }, f => { f.intent.status = 'requires_action'; }, f => { f.intent.metadata.boxbin_save_requested = 'false'; }, f => { f.method.customer = 'cus_B'; }]) {
    const f = fixture(); change(f);
    await assert.rejects(() => f.api.billingOperation(f.ctx, { operation: 'remember_payment_method', paymentIntentId: 'pi_A', consent: true }), /BILLING_FORBIDDEN/);
    assert.equal(f.calls.some(call => call.path.startsWith('payment_methods/') && call.method === 'POST'), false);
  }
  const f = fixture();
  await assert.rejects(() => f.api.billingOperation(f.ctx, { operation: 'authorize_saved_payment_method', paymentMethodId: 'pm_B' }), /BILLING_FORBIDDEN/);
  await assert.rejects(() => f.api.billingOperation(f.ctx, { operation: 'authorize_saved_payment_method', paymentMethodId: 'pm_A' }), /BILLING_FORBIDDEN/);
});

test('forgetting removes future checkout consent but does not detach a subscription renewal card', async () => {
  const f = fixture(); f.method.metadata.boxbin_saved_actor = A;
  await f.api.billingOperation(f.ctx, { operation: 'forget_payment_method', paymentMethodId: 'pm_A' });
  assert.equal((await f.api.billingOperation(f.ctx, { operation: 'saved_payment_methods' })).methods.length, 0);
  assert.equal(f.method.customer, 'cus_A'); assert.equal(f.sub.default_payment_method, 'pm_A');
  assert.equal(f.method.allow_redisplay, 'limited'); assert.equal(f.calls.some(call => call.path.includes('detach')), false);
});

test('token setup follows the current save choice and stored cards must belong to the actor', async () => {
  const f = fixture(); f.intent.status = 'requires_payment_method';
  await f.api.billingOperation(f.ctx, { operation: 'configure_token_payment_method', paymentIntentId: 'pi_A', savePaymentMethod: true });
  assert.equal(f.intent.setup_future_usage, 'on_session'); assert.equal(f.intent.customer, 'cus_A');
  await f.api.billingOperation(f.ctx, { operation: 'configure_token_payment_method', paymentIntentId: 'pi_A', savePaymentMethod: false });
  assert.equal(f.intent.setup_future_usage, ''); assert.equal(f.intent.metadata.boxbin_save_requested, 'false');
  await assert.rejects(() => f.api.billingOperation(f.ctx, { operation: 'configure_token_payment_method', paymentIntentId: 'pi_A', savedPaymentMethodId: 'pm_B' }), /BILLING_FORBIDDEN/);
});

test('an opted-in subscription card is reused on its existing Stripe customer', async () => {
  const f = fixture();
  await f.api.billingOperation(f.ctx, { operation: 'remember_payment_method', subscriptionId: 'sub_A', consent: true });
  await f.api.billingOperation(f.ctx, { operation: 'create_subscription', planId: 'price_A', paymentMethodId: 'pm_A', savedPaymentMethodId: 'pm_A' });
  const creation = f.calls.find(call => call.path === 'subscriptions' && call.method === 'POST');
  assert.equal(creation.body.get('customer'), 'cus_A'); assert.equal(creation.body.get('default_payment_method'), 'pm_A');
  assert.equal(f.calls.some(call => call.path === 'customers' || call.path.endsWith('/attach')), false);
});

test('customer mapping is service-only, isolated by actor and cannot be rebound to another user', async () => {
  const db = await database();
  try {
    const one = (await db.query('select billing_reserve_payment_customer($1) r', [A])).rows[0].r;
    const again = (await db.query('select billing_reserve_payment_customer($1) r', [A])).rows[0].r;
    assert.equal(one.id, again.id);
    await db.query('select billing_link_payment_customer($1,$2,$3)', [A, 'cus_A', one.id]);
    await assert.rejects(() => db.query('select billing_link_payment_customer($1,$2)', [B, 'cus_A']));
    await assert.rejects(() => db.query('select billing_link_payment_customer($1,$2,$3)', [B, 'cus_B', randomUUID()]));
    assert.equal((await db.query('select billing_payment_customers_for_actor($1) r', [B])).rows[0].r.length, 0);
    await db.exec('set role authenticated');
    await assert.rejects(() => db.query('select * from billing_payment_customers'));
    await assert.rejects(() => db.query('select billing_payment_customers_for_actor($1)', [A]));
    await db.exec('reset role');
    const columns = (await db.query("select column_name from information_schema.columns where table_name='billing_payment_customers'")).rows.map(row => row.column_name);
    assert.equal(columns.some(name => /card|cvc|name|address/.test(name)), false);
  } finally { await db.close(); }
});


test('a shared inventory subscription does not let another member remember the original payer card', async () => {
  const f = fixture();
  f.ctx.actor = B; f.ctx.owner = A;
  f.local.push({ stripeSubscriptionId: 'sub_A' });
  await assert.rejects(() => f.api.billingOperation(f.ctx, { operation: 'remember_payment_method', subscriptionId: 'sub_A', consent: true }), /BILLING_FORBIDDEN/);
  assert.equal(f.calls.some(call => call.path.startsWith('payment_methods/') && call.method === 'POST'), false);
});

test('a new token payment opens without saving or sending empty Stripe customer fields', async () => {
  const f = fixture(); Object.assign(f.intent, { status: 'requires_payment_method', customer: null, setup_future_usage: null });
  await f.api.billingOperation(f.ctx, { operation: 'configure_token_payment_method', paymentIntentId: 'pi_A', savePaymentMethod: false });
  const update = f.calls.find(call => call.path === 'payment_intents/pi_A' && call.method === 'POST');
  assert.equal(update.body.has('customer'), false);
  assert.equal(update.body.has('setup_future_usage'), false);
  assert.equal(f.intent.customer, null);
  assert.equal(f.intent.metadata.boxbin_save_requested, 'false');
});

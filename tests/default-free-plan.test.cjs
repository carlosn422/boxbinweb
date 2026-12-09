const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fixture, A, B } = require('./helpers/runtime.cjs');

test('profile initialization assigns Free once and preserves all existing billing states', async () => {
  const db = await fixture();
  const sync = async actor => db.exec(`set role authenticated; set request.jwt.claim.sub='${actor}'; select app_sync_profile(); reset role;`);
  try {
    await sync(A);
    await sync(A);
    let rows = (await db.query('select * from subscriptions where "userId"=$1', [A])).rows;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].planId, 'price_1RsS0YFYljVxujDOoN45sOct');
    assert.equal(rows[0].status, 'active');
    assert.equal(rows[0].stripeSubscriptionId, null);
    for (const status of ['active', 'trialing', 'past_due', 'incomplete', 'canceled']) {
      await db.query('update subscriptions set "planId"=$1,status=$2,"stripeSubscriptionId"=$3 where "userId"=$4', ['price_paid', status, 'sub_existing', A]);
      await sync(A);
      rows = (await db.query('select * from subscriptions where "userId"=$1', [A])).rows;
      assert.equal(rows.length, 1);
      assert.equal(rows[0].planId, 'price_paid');
      assert.equal(rows[0].status, status);
      assert.equal(rows[0].stripeSubscriptionId, 'sub_existing');
    }
    // Migrated ownership must use the trusted mapping, not a new auth UUID row.
    await db.query('update auth.users set raw_app_meta_data=$1 where id=$2', [{ inventory_user_id: 'legacy-owner' }, B]);
    await sync(B);
    assert.equal((await db.query('select count(*) n from subscriptions where "userId"=$1', ['legacy-owner'])).rows[0].n, 1);
    assert.equal((await db.query('select count(*) n from subscriptions where "userId"=$1', [B])).rows[0].n, 0);
    assert.equal((await db.query('select count(*) n from billing_receipts')).rows[0].n, 0);
    await db.exec("set role anon; set request.jwt.claim.sub='';");
    await assert.rejects(() => db.query('select app_sync_profile()'), /permission denied|APP_UNAUTHORIZED/);
  } finally { await db.close(); }
});

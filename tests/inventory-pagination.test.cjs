const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadTS } = require('./helpers/runtime.cjs');

function fixture({ count = 1203, failAt, missingData = false } = {}) {
  const calls = [];
  const rows = Array.from({ length: count }, (_, id) => ({ id: String(id) }));
  const supabase = { from(table) {
    const call = { table, filters: [], orders: [] };
    calls.push(call);
    const query = {
      select(columns) { call.columns = columns; return query; },
      eq(...args) { call.filters.push(args); return query; },
      order(...args) { call.orders.push(args); return query; },
      async range(from, to) {
        call.range = [from, to];
        if (from === failAt) return { data: null, error: Error('Page failed') };
        return { data: missingData ? null : rows.slice(from, to + 1), error: null };
      },
    };
    return query;
  } };
  return { calls, ...loadTS('src/services/inventoryService.ts', {
    '@/lib/supabase': { supabase }, i18next: { t: key => key },
  }) };
}

test('Reads all 1203 items, preserving owner/bin filters and unique ordering on every page', async () => {
  const f = fixture();
  const rows = await f.readInventoryRows('items', 'owner', { binId: 'bin', orderBy: 'createdAt', ascending: false });
  assert.equal(rows.length, 1203);
  assert.equal(new Set(rows.map(row => row.id)).size, 1203);
  assert.deepEqual(f.calls.map(call => call.range), [[0, 499], [500, 999], [1000, 1499]]);
  for (const call of f.calls) {
    assert.deepEqual(call.filters, [['userId', 'owner'], ['binId', 'bin']]);
    assert.equal(call.orders[0][0], 'createdAt');
    assert.equal(call.orders[0][1].ascending, false);
    assert.equal(call.orders[1][0], 'id');
  }
});

test('A failed later page rejects the whole load instead of publishing a partial inventory', async () => {
  const f = fixture({ failAt: 500 });
  await assert.rejects(f.readInventoryRows('items', 'owner'), /Page failed/);
  assert.equal(f.calls.length, 2);
});

test('Location selector reads all pages and retains its projected fields and name ordering', async () => {
  const f = fixture({ count: 1000 });
  assert.equal((await f.readInventoryRows('locations', 'owner', { columns: 'id, name, address', orderBy: 'name' })).length, 1000);
  assert.equal(f.calls.length, 3);
  for (const call of f.calls) {
    assert.equal(call.columns, 'id, name, address');
    assert.equal(call.orders[0][0], 'name');
    assert.equal(call.orders[1][0], 'id');
  }
});

test('Missing owners and malformed responses cannot be presented as empty inventories', async () => {
  const f = fixture({ missingData: true });
  await assert.rejects(f.readInventoryRows('bins', undefined));
  assert.equal(f.calls.length, 0);
  await assert.rejects(f.readInventoryRows('bins', 'owner'));
  assert.equal((await fixture({ count: 0 }).readInventoryRows('bins', 'owner')).length, 0);
});

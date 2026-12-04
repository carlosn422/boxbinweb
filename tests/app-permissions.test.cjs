const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadTS } = require('./helpers/runtime.cjs');

function fixture({ state = 'prompt', denied = false, storage = new Map(), unsupported = false } = {}) {
  let requests = 0, stopped = 0;
  const navigator = {
    permissions: { query: async () => { if (unsupported) throw Error('unsupported'); return { state }; } },
    mediaDevices: { getUserMedia: async () => {
      requests++;
      if (denied) throw Error('denied');
      state = 'granted';
      return { getTracks: () => [{ stop() { stopped++; } }] };
    } }
  };
  const service = loadTS('src/services/appPermissions.ts', { '@/lib/copilotI18n': { copilotText: key => key } }, {
    navigator, localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) }
  });
  return { service, storage, requests: () => requests, stopped: () => stopped, revoke: () => { state = 'prompt'; } };
}

test('Concurrent startup configuration prompts once and immediately releases the microphone', async () => {
  const f = fixture();
  assert.equal(await f.service.needsPermissionSetup(), true);
  assert.deepEqual(await Promise.all([f.service.requestStartupPermissions(), f.service.requestStartupPermissions()]), [true, true]);
  assert.equal(f.requests(), 1); assert.equal(f.stopped(), 1);
  assert.equal(await f.service.needsPermissionSetup(), false);
  await f.service.requireMicrophonePermission();
});
test('Denial is remembered after reload; feature access never re-requests', async () => {
  const first = fixture({ denied: true });
  assert.equal(await first.service.requestStartupPermissions(), false);
  const next = fixture({ storage: first.storage });
  assert.equal(await next.service.needsPermissionSetup(), false);
  assert.equal(await next.service.requestStartupPermissions(), false);
  await assert.rejects(next.service.requireMicrophonePermission(), /micPermissionSettings/);
  assert.equal(next.requests(), 0);
});
test('Revoked permission blocks recording despite saved setup and previous grant', async () => {
  const f = fixture(); await f.service.requestStartupPermissions(); f.revoke();
  await assert.rejects(f.service.requireMicrophonePermission(), /micPermissionSettings/);
  assert.equal(f.requests(), 1);
});
test('Already granted permission needs no recording in setup; skipping persists', async () => {
  const f = fixture({ state: 'granted' });
  assert.equal(await f.service.needsPermissionSetup(), false);
  assert.equal(f.storage.get('boxbin.web.permissions.setup.v1'), 'done');
  assert.equal(await f.service.requestStartupPermissions(), true); assert.equal(f.requests(), 0);
  const skipped = fixture(); skipped.service.finishPermissionSetup();
  assert.equal(await fixture({ storage: skipped.storage }).service.needsPermissionSetup(), false);
  await assert.rejects(skipped.service.requireMicrophonePermission());
});
test('Granted permission is detected even when setup preferences were cleared', async () => {
  const f = fixture({ state: 'granted' });
  assert.equal(await f.service.needsPermissionSetup(), false);
  const reloaded = fixture({ state: 'granted', storage: new Map() });
  assert.equal(await reloaded.service.needsPermissionSetup(), false);
  assert.equal(reloaded.requests(), 0);
});
test('Denied and unsupported states are not mistaken for a grant', async () => {
  for (const options of [{ state: 'denied' }, { unsupported: true }]) {
    const f = fixture(options);
    assert.equal(await f.service.needsPermissionSetup(), true);
    assert.equal(f.requests(), 0);
  }
});
test('Unsupported permission queries never trust a persisted grant after reload', async () => {
  const f = fixture({ unsupported: true });
  await assert.rejects(f.service.requireMicrophonePermission());
  assert.equal(await f.service.requestStartupPermissions(), true);
  await f.service.requireMicrophonePermission();
  const reloaded = fixture({ unsupported: true, storage: f.storage });
  await assert.rejects(reloaded.service.requireMicrophonePermission());
  assert.equal(reloaded.requests(), 0);
});

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const vm = require('node:vm');
const i18next = require('i18next');
async function fixture({ path = '/billing', search = '', saved = 'en', native, bridge = false } = {}) {
  const i18n = i18next.createInstance(), storage = new Map([['lang', saved]]), listeners = new Map(), timers = new Map(), document = { documentElement: {} };
  const window = { location: { pathname: path, search }, __BOXBIN_APP_LANGUAGE__: native,
    ReactNativeWebView: bridge ? { postMessage() {} } : undefined, addEventListener: (event, listener) => listeners.set(event,listener) };
  const modules = { i18next: i18n, 'react-i18next': { initReactI18next: { type: '3rdParty', init() {} } },
    './locales/en/translation.json': { hello: 'Hello' }, './locales/es/translation.json': { hello: 'Hola' } };
  const code = ts.transpileModule(fs.readFileSync('src/i18n.js','utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true } }).outputText;
  const mod = { exports: {} };
  vm.runInNewContext(`(function(require,module,exports){${code}})`, { window, document, URLSearchParams, setTimeout: fn => { const id = Symbol(); timers.set(id, fn); return id; }, clearTimeout: id => timers.delete(id), localStorage: { getItem: key => storage.get(key), setItem: (key,value) => storage.set(key,value) } })(name => modules[name],mod,mod.exports);
  return { i18n, storage, window, listeners, document, tick: () => { const pending = [...timers.values()]; timers.clear(); pending.forEach(fn => fn()); } };
}
test('native app selection wins over a stale web preference, including late bridge injection', async () => {
  const f = await fixture({ bridge: true, native: 'es' });
  assert.equal(f.i18n.language,'es'); assert.equal(f.storage.get('lang'),'es');
  f.window.__BOXBIN_APP_LANGUAGE__='en'; f.listeners.get('boxbin:language-changed')();
  assert.equal(f.i18n.language,'en'); assert.equal(f.document.documentElement.lang,'en');
  f.window.__BOXBIN_APP_LANGUAGE__='es'; f.listeners.get('boxbin:language-changed')(); assert.equal(f.i18n.language,'es');
});
test('app handoff language survives redirects; arbitrary query languages do not override ordinary browsing', async () => {
  for (const path of ['/login-by-token','/app-checkout']) {
    const f=await fixture({path,search:'?lang=es'}); assert.equal(f.i18n.language,'es'); assert.equal(f.storage.get('lang'),'es');
    const redirect=await fixture({saved:f.storage.get('lang')}); assert.equal(redirect.i18n.language,'es');
  }
  assert.equal((await fixture({search:'?lang=es'})).i18n.language,'en');
  assert.equal((await fixture({path:'/app-checkout',search:'?lang=invalid'})).i18n.language,'en');
  assert.equal((await fixture({native:'es',bridge:false})).i18n.language,'en');
});

test('language sent before the Android bridge exists is recovered without a second event', async () => {
  const f = await fixture({ saved: 'en' });
  f.window.__BOXBIN_APP_LANGUAGE__ = 'es';
  f.listeners.get('boxbin:language-changed')();
  f.window.ReactNativeWebView = { postMessage() {} };
  f.tick();
  assert.equal(f.i18n.language, 'es');
  assert.equal(f.storage.get('lang'), 'es');
  const reload = await fixture({ bridge: true, saved: f.storage.get('lang') });
  assert.equal(reload.i18n.language, 'es');
});
test('a direct native billing page retains an explicit regional Spanish handoff', async () => {
  const f = await fixture({ path: '/subscription', search: '?lang=es-MX', bridge: true, saved: 'en' });
  assert.equal(f.i18n.language, 'es');
});

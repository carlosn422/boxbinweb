import { isReactNativeWebView } from './nativeApp';

export type ExternalCheckoutKind = 'subscription' | 'tokens' | 'manage' | 'payment-method';
export type AppCheckout = { kind: ExternalCheckoutKind; account: string; priceId?: string };
const pendingKey = 'boxbin-app-checkout';
type ExternalWindow = Window & { __BOXBIN_EXTERNAL_CHECKOUT__?: boolean; ReactNativeWebView?: { postMessage(message: string): void } };

export function usesExternalCheckout() {
  return isReactNativeWebView() && ((window as ExternalWindow).__BOXBIN_EXTERNAL_CHECKOUT__ === true
    || /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1));
}
export function parseAppCheckout(search: string): AppCheckout | null {
  const params = new URLSearchParams(search), kind = params.get('kind'), account = params.get('account'), priceId = params.get('price') || undefined;
  if (!['subscription', 'tokens', 'manage', 'payment-method'].includes(kind || '') || !/^[a-zA-Z0-9-]{1,100}$/.test(account || '')) return null;
  if (priceId && !/^price_[a-zA-Z0-9]+$/.test(priceId)) return null;
  if (['subscription', 'tokens'].includes(kind!) && !priceId) return null;
  return { kind: kind as ExternalCheckoutKind, account: account!, priceId };
}
export function rememberAppCheckout() {
  if (window.location.pathname === '/app-checkout' && parseAppCheckout(window.location.search))
    sessionStorage.setItem(pendingKey, JSON.stringify({ url: window.location.pathname + window.location.search, at: Date.now() }));
}
export function pendingAppCheckout(): string | null {
  try {
    const pending = JSON.parse(sessionStorage.getItem(pendingKey) || 'null');
    if (!pending || Date.now() - pending.at > 60 * 60 * 1000 || typeof pending.at !== 'number') return null;
    const url = new URL(pending.url, window.location.origin);
    return url.origin === window.location.origin && url.pathname === '/app-checkout' && parseAppCheckout(url.search) ? url.pathname + url.search : null;
  } catch { return null; }
}
export function clearAppCheckout() { sessionStorage.removeItem(pendingKey); }
export function returnToBoxBin() {
  clearAppCheckout();
  // Run synchronously from the close gesture so Safari can open the app.
  window.location.assign('boxbin://billing-return');
}
export function checkoutReturnUrl(fallback: string) {
  return window.location.pathname === '/app-checkout' ? window.location.href : new URL(fallback, window.location.origin).href;
}
export function finishAppCheckout() {
  if (window.location.pathname !== '/app-checkout') return false;
  clearAppCheckout();
  window.location.assign('/checkout-return');
  return true;
}
export function openExternalCheckout(kind: ExternalCheckoutKind, account: string, priceId?: string) {
  const bridge = window as ExternalWindow;
  if (!bridge.__BOXBIN_EXTERNAL_CHECKOUT__ || !bridge.ReactNativeWebView) return Promise.reject(new Error('EXTERNAL_CHECKOUT_UPDATE_REQUIRED'));
  return new Promise<void>((resolve, reject) => {
    const requestId = crypto.randomUUID();
    const cleanup = () => { clearTimeout(timer); window.removeEventListener('boxbin:external-checkout-result', listener); };
    const listener = (event: Event) => {
      const result = (event as CustomEvent).detail;
      if (result?.requestId !== requestId) return;
      cleanup();
      if (result.status === 'opened') resolve();
      else reject(new Error(['BILLING_PAYMENTS_RESTRICTED', 'BILLING_RESTRICTIONS_UNAVAILABLE'].includes(result.code)
        ? result.code : 'EXTERNAL_CHECKOUT_FAILED'));
    };
    const timer = window.setTimeout(() => { cleanup(); reject(new Error('EXTERNAL_CHECKOUT_FAILED')); }, 15000);
    window.addEventListener('boxbin:external-checkout-result', listener);
    try { bridge.ReactNativeWebView!.postMessage(JSON.stringify({ type: 'EXTERNAL_CHECKOUT_REQUEST', requestId, userId: account, kind, priceId })); }
    catch (error) { cleanup(); reject(error); }
  });
}

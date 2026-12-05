import { useEffect, useState } from 'react';
import { supabase } from './supabase';
import { isReactNativeWebView } from './nativeApp';

type PaymentWindow = Window & {
  __BOXBIN_NATIVE_PAYMENTS__?: { version: number; savedPaymentMethods?: boolean };
  ReactNativeWebView?: { postMessage: (message: string) => void };
};
const available = () => isReactNativeWebView() && (window as PaymentWindow).__BOXBIN_NATIVE_PAYMENTS__?.version === 1;
export function useNativePaymentsAvailable() {
  const [ready, setReady] = useState(available);
  useEffect(() => {
    const update = () => setReady(available());
    window.addEventListener('boxbin:native-payments-ready', update);
    update();
    return () => window.removeEventListener('boxbin:native-payments-ready', update);
  }, []);
  return ready;
}
export const nativeSavedPaymentsAvailable = () => (window as PaymentWindow).__BOXBIN_NATIVE_PAYMENTS__?.savedPaymentMethods === true;
export async function requestNativeCheckout(kind: 'tokens' | 'subscription', priceId: string, couponCode?: string, preferences?: { savePaymentMethod: boolean; savedPaymentMethodId?: string }) {
  if (!available()) throw Object.assign(new Error('Native payment unavailable'), { code: 'NATIVE_PAYMENT_UNAVAILABLE' });
  const { data, error } = await supabase.auth.getSession();
  if (error || !data.session) throw Object.assign(new Error('Session required'), { code: 'BILLING_UNAUTHORIZED' });
  const requestId = crypto.randomUUID();
  return new Promise<{ status: 'success' | 'canceled' }>((resolve, reject) => {
    const cleanup = () => { clearTimeout(timer); window.removeEventListener('boxbin:native-payment-result', listener); };
    const listener = (event: Event) => {
      const result = (event as CustomEvent).detail;
      if (result?.requestId !== requestId) return;
      cleanup();
      if (result.status === 'success' || result.status === 'canceled') resolve({ status: result.status });
      else reject(Object.assign(new Error('Native payment did not complete'), { code: result.code || 'BILLING_PAYMENT_PENDING' }));
    };
    // A timeout is uncertain: never switch to a second payment flow automatically.
    const timer = window.setTimeout(() => {
      cleanup(); reject(Object.assign(new Error('Payment verification pending'), { code: 'BILLING_PAYMENT_PENDING' }));
    }, 5 * 60 * 1000);
    window.addEventListener('boxbin:native-payment-result', listener);
    try {
      (window as PaymentWindow).ReactNativeWebView!.postMessage(JSON.stringify({ type: 'NATIVE_CHECKOUT_REQUEST', requestId,
        userId: data.session!.user.id, kind, priceId, ...preferences, ...(couponCode ? { couponCode } : {}) }));
    } catch (error) { cleanup(); reject(error); }
  });
}

import { supabase } from './supabase';
import type { AppCheckout } from './externalCheckout';

// Capture and scrub before rendering checkout or loading payment widgets.
const initialCode = window.location.pathname === '/app-checkout'
  ? new URLSearchParams(window.location.hash.slice(1)).get('checkout_code') : null;
if (initialCode !== null) window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
export const hasCheckoutHandoff = initialCode !== null;
let completion: Promise<void> | undefined;

export function completeCheckoutHandoff(checkout: AppCheckout): Promise<void> {
  // React StrictMode/remounts must never consume the same code twice.
  if (!completion) completion = (async () => {
    if (!initialCode || !/^[a-f0-9]{64}$/.test(initialCode)) throw new Error('HANDOFF_INVALID');
    const { data, error } = await supabase.functions.invoke('boxbin-checkout-handoff', {
      body: { operation: 'consume', code: initialCode, checkout },
    });
    if (error || data?.session?.userId !== checkout.account || data?.checkout?.account !== checkout.account
      || data.checkout.kind !== checkout.kind || data.checkout.priceId !== checkout.priceId
      || !data.session.access_token || !data.session.refresh_token) throw new Error('HANDOFF_EXPIRED');
    const signedIn = await supabase.auth.setSession({ access_token: data.session.access_token, refresh_token: data.session.refresh_token });
    if (signedIn.error || signedIn.data.user?.id !== checkout.account) throw new Error('HANDOFF_FAILED');
  })();
  return completion;
}

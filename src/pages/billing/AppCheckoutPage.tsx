import CheckoutPresentation from './CheckoutPresentation';
import { completeCheckoutHandoff, hasCheckoutHandoff } from '@/lib/checkoutHandoff';
import { useEffect, useState } from 'react';
import { Elements } from '@stripe/react-stripe-js';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@/context/AuthContext';
import { supabase } from '@/lib/supabase';
import { getStripePlans, stripePromise } from '@/lib/stripe';
import { isReactNativeWebView } from '@/lib/nativeApp';
import { clearAppCheckout, finishAppCheckout, parseAppCheckout, rememberAppCheckout, returnToBoxBin } from '@/lib/externalCheckout';
import LoginPage from '@/pages/auth/login';
import CheckoutForm from './CheckoutForm';
import TokenCheckoutForm from './TokenCheckoutForm';
import PaymentMethodForm from './PaymentMethodForm';
import ActiveSubscriptionPage from './ActiveSubscriptionPage';
import { Button } from '@/components/ui/button';

export default function AppCheckoutPage() {
  const { t, i18n } = useTranslation(), { currentUser, refreshUser } = useAuth();
  const [request] = useState(() => parseAppCheckout(window.location.search));
  const [catalog, setCatalog] = useState<any[] | null>(null), [error, setError] = useState(false), [attempt, setAttempt] = useState(0);
  const [switching, setSwitching] = useState(false);
  const [handoff, setHandoff] = useState<'pending' | 'done' | 'failed'>(hasCheckoutHandoff ? 'pending' : 'done');
  const authorized = handoff === 'done' && !!request && currentUser?.id === request.account;
  useEffect(() => {
    if (!hasCheckoutHandoff || !request || isReactNativeWebView()) return;
    let alive = true;
    void completeCheckoutHandoff(request).then(async () => {
      await refreshUser();
      if (alive) setHandoff('done');
    }).catch(() => { if (alive) setHandoff('failed'); });
    return () => { alive = false; };
    // The initial request is immutable; the completion promise is shared across StrictMode mounts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request]);
  useEffect(() => { if (!request || isReactNativeWebView()) return; if (authorized) clearAppCheckout(); else rememberAppCheckout(); }, [request, authorized]);
  useEffect(() => {
    if (!authorized || !request || !['tokens', 'subscription'].includes(request.kind)) return;
    let alive = true; setError(false); setCatalog(null);
    void getStripePlans().then(plans => { if (alive) setCatalog(plans); }).catch(() => { if (alive) setError(true); });
    return () => { alive = false; };
  }, [authorized, request, attempt]);
  if (isReactNativeWebView()) return <p role="alert" className="p-6">{t('externalCheckout.updateRequired')}</p>;
  if (!request) return <p role="alert" className="p-6">{t('externalCheckout.invalid')}</p>;
  const returnLink = <a href="boxbin://billing-return" className="underline text-sm" onClick={clearAppCheckout}>{t('externalCheckout.return')}</a>;
  if (handoff === 'pending') return <main className="max-w-lg mx-auto p-6 space-y-4 text-center"><p role="status">{t('externalCheckout.signingIn')}</p>{returnLink}</main>;
  if (handoff === 'failed') return <main className="max-w-lg mx-auto p-6 space-y-4 text-center"><p role="alert">{t('externalCheckout.handoffExpired')}</p>{returnLink}</main>;
  if (!currentUser) return <><div className="p-4 text-center bg-amber-50"><p>{t('externalCheckout.signIn')}</p>{returnLink}</div><LoginPage /></>;
  if (!authorized) return <main className="max-w-lg mx-auto p-6 space-y-4">
    <p role="alert">{t('externalCheckout.wrongAccount')}</p>
    <Button disabled={switching} onClick={async () => {
      setSwitching(true); setError(false);
      try { const result = await supabase.auth.signOut({ scope: 'local' }); if (result.error) throw result.error; await refreshUser(); }
      catch { setError(true); } finally { setSwitching(false); }
    }}>{t('externalCheckout.switchAccount')}</Button>
    {error && <p role="alert">{t('externalCheckout.failed')}</p>}{returnLink}
  </main>;
  if (request.kind === 'manage') return <><div className="p-4 text-center">{returnLink}</div><ActiveSubscriptionPage initialUpgradePrice={request.priceId} /></>;
  if (!stripePromise) return <p role="alert" className="p-6">{t('billingRecovery.unavailable')}</p>;
  const plan = catalog?.find(item => item.id === request.priceId && item.unit_amount > 0 && (request.kind === 'tokens'
    ? !item.recurring && Number(item.metadata?.tokens) > 0 : item.recurring && (item.metadata?.bins !== undefined || item.metadata?.items !== undefined)));
  return <main className="max-w-lg mx-auto p-5 space-y-5">
    {!plan && <header className="flex items-center justify-between gap-4"><h1 className="text-xl font-semibold">{t('externalCheckout.title')}</h1>{returnLink}</header>}
    {request.kind === 'payment-method' ? <Elements stripe={stripePromise} options={{ locale: i18n.resolvedLanguage === 'es' ? 'es' : 'en' }}><PaymentMethodForm onSuccess={() => { finishAppCheckout(); }} /></Elements>
      : error ? <div role="alert"><p>{t('externalCheckout.failed')}</p><Button onClick={() => setAttempt(value => value + 1)}>{t('subscription.tryAgain')}</Button></div>
      : !catalog ? <p role="status">{t('subscription.loading')}</p>
      : !plan ? <p role="alert">{t('externalCheckout.unavailable')}</p>
      : <CheckoutPresentation desktopDialog title={t('externalCheckout.title')} description={plan.product?.name}
        onDismiss={returnToBoxBin}
        summary={{ price: new Intl.NumberFormat(undefined, { style: 'currency', currency: plan.currency }).format(plan.unit_amount / 100),
          note: t(request.kind === 'tokens' ? 'billingSheet.oneTimeNote' : 'billingSheet.renewalNote') }}><Elements stripe={stripePromise} options={{ locale: i18n.resolvedLanguage === 'es' ? 'es' : 'en' }}>
        {request.kind === 'tokens' ? <TokenCheckoutForm userId={currentUser.uid} packageId={plan.id} tokens={Number(plan.metadata.tokens)} price={plan.unit_amount} currency={plan.currency} />
          : <CheckoutForm userId={currentUser.uid} planId={plan.id} originalPrice={plan.unit_amount} currency={plan.currency} planName={plan.product?.name} recurring={plan.recurring} />}
      </Elements></CheckoutPresentation>}
  </main>;
}

export function CheckoutReturnPage() {
  const { t } = useTranslation();
  useEffect(() => { clearAppCheckout(); }, []);
  // Returning is not a payment receipt. The app fetches actual server state.
  return <main className="max-w-lg mx-auto p-6 space-y-5 text-center">
    <h1 className="text-xl font-semibold">{t('externalCheckout.return')}</h1>
    <p>{t('externalCheckout.returnDescription')}</p>
    <a className="inline-flex rounded-xl bg-slate-900 text-white px-6 py-3" href="boxbin://billing-return">{t('externalCheckout.return')}</a>
    <p className="text-sm text-slate-500">{t('externalCheckout.returnFallback')}</p>
  </main>;
}

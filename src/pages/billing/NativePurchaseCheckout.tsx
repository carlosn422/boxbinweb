import { useCallback, useEffect, useRef, useState } from 'react';
import { CreditCard, Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { requestNativeCheckout, nativeSavedPaymentsAvailable } from '@/lib/nativePayments';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useSavedPaymentChoice, SavedPaymentSelector, SavePaymentConsent } from './SavedPaymentChoice';
import { useCheckoutActivity } from './CheckoutPresentation';

export default function NativePurchaseCheckout({ kind, priceId }: { kind: 'tokens' | 'subscription'; priceId: string }) {
  const { t } = useTranslation();
  const [loading, setLoading] = useState(false);
  const [coupon, setCoupon] = useState('');
  const [error, setError] = useState('');
  const choice = useSavedPaymentChoice();
  const savedMethodsSupported = nativeSavedPaymentsAvailable();
  const busy = useRef(false);
  const alive = useRef(true);
  useCheckoutActivity(loading);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const pay = useCallback(async () => {
    if (busy.current) return;
    busy.current = true; setLoading(true); setError('');
    try {
      await requestNativeCheckout(kind, priceId, coupon.trim(), savedMethodsSupported ? { savePaymentMethod: choice.save && !choice.selected, savedPaymentMethodId: choice.selectedId || undefined } : undefined);
    } catch (error) {
      const code = (error as { code?: string })?.code;
      if (alive.current) setError(code === 'BILLING_CARD_SAVE_FAILED' ? 'savedPayment.saveFailed' : code === 'BILLING_INVALID_COUPON' ? 'subscription.checkout.couponInvalid'
        : ['NATIVE_PAYMENT_UNAVAILABLE', 'BILLING_CONFIGURATION'].includes(code || '') ? 'nativePayments.unavailable'
        : code === 'BILLING_UNAUTHORIZED' ? 'inventory.sessionRequired'
        : code === 'BILLING_PAYMENT_CANCELED' ? 'nativePayments.canceled'
        : code === 'BILLING_CARD_DECLINED' ? 'nativePayments.declined'
        : code === 'NATIVE_PAYMENT_OPEN_FAILED' ? 'nativePayments.openFailed'
        : 'nativePayments.pending');
    } finally {
      busy.current = false;
      if (alive.current) setLoading(false);
    }
  }, [kind, priceId, coupon, savedMethodsSupported, choice.save, choice.selected, choice.selectedId]);

  return <div className="space-y-4" data-native-checkout>
    <p className="text-sm text-slate-500">{t('nativePayments.description')}</p>
    {kind === 'subscription' && <div className="space-y-2">
      <Label htmlFor="nativeCoupon">{t('subscription.checkout.discountCode')}</Label>
      <Input id="nativeCoupon" value={coupon} onChange={event => setCoupon(event.target.value)} disabled={loading}
        placeholder={t('subscription.checkout.couponPlaceholder')} autoComplete="off" maxLength={100} />
    </div>}
    {savedMethodsSupported && <><SavedPaymentSelector choice={choice} disabled={loading} /><SavePaymentConsent choice={choice} disabled={loading} subscription={kind === 'subscription'} /></>}
    {error && <p role="alert" className="text-sm text-red-500">{t(error)}</p>}
    <Button type="button" data-checkout-primary onClick={() => void pay()} disabled={loading || choice.forgetting} className="w-full min-h-12 h-auto whitespace-normal rounded-xl">
      {loading ? <Loader2 className="size-4 animate-spin" /> : <CreditCard className="size-4" />}
      {t(loading ? 'nativePayments.opening' : 'nativePayments.continue')}
    </Button>
  </div>;
}

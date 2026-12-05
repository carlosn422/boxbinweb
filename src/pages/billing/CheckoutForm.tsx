import ExternalCheckoutButton from './ExternalCheckoutButton';
import BillingLegalLinks from './BillingLegalLinks';
import { usesExternalCheckout, finishAppCheckout, checkoutReturnUrl } from '@/lib/externalCheckout';
import { useSavedPaymentChoice, SavedPaymentSelector, SavePaymentConsent } from './SavedPaymentChoice';
import NativePurchaseCheckout from './NativePurchaseCheckout';
import ExpressWalletCheckout, { type WalletConfirmation } from './ExpressWalletCheckout';
import type { WalletRecurring } from '@/lib/walletAgreement';
import { useNativePaymentsAvailable } from '@/lib/nativePayments';
import { useCheckoutActivity, useCheckoutCardStyle } from './CheckoutPresentation';
import { CardElement, useStripe, useElements } from '@stripe/react-stripe-js';
import { useState, useMemo, useRef, useEffect } from 'react';
import { usePaymentAvailability } from './usePaymentAvailability';
import { useTranslation } from 'react-i18next';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useAuth } from '@/context/AuthContext';
import { Button } from '@/components/ui/button';
import { createStripeSubscriptionCupons, syncStripeSubscription, billingRequest, billingErrorMessage, rememberPaymentMethod } from '@/lib/stripe';

type CheckoutFormProps = {
  userId: string | undefined;
  planId: string;
  originalPrice: number; // Price in cents (e.g., 2999 for $29.99)
  currency?: string; // Default to 'usd'
  planName?: string;
  recurring?: WalletRecurring;
};

interface CouponValidation {
  valid: boolean;
  coupon?: {
    id: string;
    percent_off?: number;
    amount_off?: number;
    currency?: string;
    name?: string;
    duration: string;
    duration_in_months?: number | null;
  };
  error?: string;
}

export default function CheckoutForm({ userId, planId, originalPrice, currency = 'usd', planName = 'BoxBin', recurring }: CheckoutFormProps) {
  const { t, i18n } = useTranslation();
  const nativePayments = useNativePaymentsAvailable();
  const stripe = useStripe();
  const cardStyle = useCheckoutCardStyle();
  const elements = useElements();
  const { currentUser } = useAuth();
  const unavailable = usePaymentAvailability();
  const busy = useRef(false);
  const completedSetup = useRef<string | undefined>(undefined);
  const paidSubscription = useRef<string | null>(null);
  const paymentChoice = useSavedPaymentChoice();
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  useCheckoutActivity(loading);
  const [nameOnCard, setNameOnCard] = useState('');

  // Coupon states
  const [couponCode, setCouponCode] = useState('');
  const [appliedCoupon, setAppliedCoupon] = useState<CouponValidation | null>(null);
  const [couponLoading, setCouponLoading] = useState(false);
  const [couponError, setCouponError] = useState<string | null>(null);

  // Calculate final price with coupon discount
  const finalPrice = useMemo(() => {
    if (!appliedCoupon?.coupon) return originalPrice;

    const coupon = appliedCoupon.coupon;
    let discount = 0;

    if (coupon.percent_off) {
      discount = Math.round((originalPrice * coupon.percent_off) / 100);
    } else if (coupon.amount_off) {
      discount = coupon.amount_off;
    }

    return Math.max(0, originalPrice - discount);
  }, [originalPrice, appliedCoupon]);

  useEffect(() => {
    setAppliedCoupon(null);
    setCouponCode('');
    setCouponError(null);
    setError(null);
    paidSubscription.current = null;
    completedSetup.current = undefined;
  }, [planId]);

  const discountAmount = originalPrice - finalPrice;

  // Format price for display
  const formatPrice = (priceInCents: number) => {
    return new Intl.NumberFormat(i18n.resolvedLanguage, { style: "currency", currency }).format(priceInCents / 100);
  };

  // Validate the coupon through the Supabase Edge Function.
  const validateCoupon = async () => {
    if (!couponCode.trim()) {
      setCouponError('subscription.checkout.couponRequired');
      return;
    }

    setCouponLoading(true);
    setCouponError(null);

    try {
      const data = await billingRequest('validate_coupon', { couponCode: couponCode.trim(), planId });

      const couponRes = data as CouponValidation;

      if (couponRes?.valid && couponRes?.coupon) {
        setAppliedCoupon(couponRes);
        setCouponError(null);
      } else {
        setCouponError('subscription.checkout.couponInvalid');
        setAppliedCoupon(null);
      }
    } catch (err: any) {
      console.error('Error validating coupon:', err);
      setCouponError('subscription.checkout.couponError');
      setAppliedCoupon(null);
    } finally {
      setCouponLoading(false);
    }
  };

  // Function to remove coupon
  const removeCoupon = () => {
    setAppliedCoupon(null);
    setCouponCode('');
    setCouponError(null);
  };

  const beginPayment = () => {
    if (!stripe || !elements || !userId || busy.current || unavailable || couponLoading || paymentChoice.forgetting) return false;
    busy.current = true; setLoading(true); setError(null);
    return true;
  };
  const finishPayment = () => { busy.current = false; setLoading(false); };
  const pay = async (wallet?: WalletConfirmation) => {
    if (!stripe || !elements) { finishPayment(); return; }
    try {
      if (!currentUser || currentUser.uid !== userId) throw new Error(t('inventory.sessionRequired'));
      const recoveryKey = `boxbin-paid-subscription:${currentUser.id}:${planId}:${appliedCoupon?.coupon?.id || ''}`;
      const recovery = JSON.parse(localStorage.getItem(recoveryKey) || 'null');
      if (recovery?.subscriptionId) {
        paidSubscription.current = recovery.subscriptionId;
        completedSetup.current = recovery.setupIntentId;
      }
      if (!paidSubscription.current) {
        if (wallet) {
          const submitted = await wallet.elements.submit();
          if (submitted.error) throw submitted.error;
        }
        const card = elements.getElement(CardElement);
        if (!wallet && !paymentChoice.selected && !card) throw new Error(t('billingRecovery.unavailable'));
        const method = !wallet && paymentChoice.selected ? { paymentMethod: { id: paymentChoice.selected.id, billing_details: { name: paymentChoice.selected.name } }, error: undefined } : wallet ? await stripe.createPaymentMethod({ elements: wallet.elements }) : await stripe.createPaymentMethod({
          type: 'card', card: card!, billing_details: { name: nameOnCard || undefined, email: currentUser.email || undefined },
        });
        if (method.error) throw method.error;
        const paymentMethod = method.paymentMethod;
        const result = await createStripeSubscriptionCupons(planId, appliedCoupon?.coupon?.id, {},
          paymentMethod.id, wallet ? { amount: finalPrice, currency } : undefined, !wallet ? paymentChoice.selectedId || undefined : undefined);
        if (result.setupClientSecret) {
          const setup = wallet ? await stripe.confirmSetup({ clientSecret: result.setupClientSecret,
            confirmParams: { payment_method: paymentMethod.id, return_url: checkoutReturnUrl('/subscription') }, redirect: 'if_required' })
            : await stripe.confirmCardSetup(result.setupClientSecret, { payment_method: paymentMethod.id });
          if (setup.error) throw setup.error;
          if (setup.setupIntent?.status !== 'succeeded') throw new Error(t('records.paymentPending'));
          completedSetup.current = setup.setupIntent.id;
        }
        if (result.paymentStatus === 'processing') throw new Error(t('records.paymentPending'));
        if (result.clientSecret && result.paymentStatus !== 'succeeded') {
          if (wallet) {
            const invoice = await stripe.retrievePaymentIntent(result.clientSecret);
            if (invoice.error) throw invoice.error;
            if (invoice.paymentIntent?.amount !== finalPrice || invoice.paymentIntent?.currency !== currency) throw new Error(t('walletCheckout.offerChanged'));
          }
          const confirmation = wallet ? await stripe.confirmPayment({ clientSecret: result.clientSecret,
            confirmParams: { payment_method: paymentMethod.id, return_url: checkoutReturnUrl('/subscription') }, redirect: 'if_required' })
            : await stripe.confirmCardPayment(result.clientSecret, { payment_method: paymentMethod.id });
          if (confirmation.error) throw confirmation.error;
          if (confirmation.paymentIntent?.status !== 'succeeded') throw new Error(t('records.paymentPending'));
        }
        if (!result.clientSecret && !['active', 'trialing'].includes(result.status)) throw new Error(t('records.paymentPending'));
        paidSubscription.current = result.subscriptionId;
        localStorage.setItem(recoveryKey, JSON.stringify({ subscriptionId: result.subscriptionId, setupIntentId: completedSetup.current }));
      }
      const saved = await syncStripeSubscription(paidSubscription.current!, completedSetup.current);
      if (!['active', 'trialing'].includes(saved.status)) throw new Error(t('records.paymentIncomplete'));
      if (!wallet && paymentChoice.save && !paymentChoice.selected) await rememberPaymentMethod({ subscriptionId: paidSubscription.current! });
      localStorage.removeItem(recoveryKey);
      if (finishAppCheckout()) return;
      if ((window as any).ReactNativeWebView) {
        (window as any).ReactNativeWebView.postMessage(JSON.stringify({ type: 'SUBSCRIPTION_SUCCESS' }));
      } else { window.location.href = '/home'; }
    } catch (err) {
      const message = (err as { code?: string })?.code === 'BILLING_CARD_SAVE_FAILED' ? billingErrorMessage(err) : paidSubscription.current ? t('billingRecovery.syncPending') : billingErrorMessage(err);
      setError(message);
      wallet?.event.paymentFailed({ reason: 'fail', message });
    } finally { finishPayment(); }
  };

  if (usesExternalCheckout()) return <ExternalCheckoutButton kind="subscription" priceId={planId} />;
  if (nativePayments) return <NativePurchaseCheckout key={planId} kind="subscription" priceId={planId} />;

  return (
    <form onSubmit={event => { event.preventDefault(); if (beginPayment()) void pay(); }} noValidate={!!paidSubscription.current} className="min-w-0 space-y-6 break-words">
      <BillingLegalLinks />
      <ExpressWalletCheckout kind="subscription" productId={planId} name={planName} amount={finalPrice} originalAmount={originalPrice}
        currency={currency} recurring={recurring} coupon={appliedCoupon?.coupon} disabled={loading || unavailable || couponLoading}
        onStart={beginPayment} onCancel={finishPayment} onConfirm={pay} />
      <fieldset disabled={loading || !!paidSubscription.current} className="min-w-0 space-y-6">
      {/* Coupon section */}
      <details className="space-y-3 rounded-xl border p-3" open={appliedCoupon ? true : undefined}>
        <summary className="cursor-pointer text-sm font-medium">{t("subscription.checkout.discountCode")}</summary>

        {!appliedCoupon ? (
          <div className="flex flex-col gap-2 sm:flex-row">
            <Input
              id="couponCode"
              placeholder={t("subscription.checkout.couponPlaceholder")}
              value={couponCode}
              onChange={(e) => setCouponCode(e.target.value.toUpperCase())}
              className="min-w-0 flex-1"
            />
            <Button
              type="button"
              variant="outline"
              onClick={validateCoupon}
              disabled={couponLoading || !couponCode.trim()}
            >
              {couponLoading ? t("subscription.checkout.validating") : t("subscription.checkout.apply")}
            </Button>
          </div>
        ) : (
          <div className="p-3 bg-green-50 border border-green-200 rounded-md">
            <div className="flex flex-wrap gap-2 justify-between items-start">
              <div>
                <p className="font-medium text-green-800">
                  {t("subscription.checkout.couponApplied", { name: appliedCoupon.coupon?.name || couponCode })}
                </p>
                <p className="text-sm text-green-600">
                  {t("subscription.checkout.discount")} {
                    appliedCoupon.coupon?.percent_off
                      ? `${appliedCoupon.coupon.percent_off}%`
                      : appliedCoupon.coupon?.amount_off
                        ? `$${(appliedCoupon.coupon.amount_off / 100).toFixed(2)} ${appliedCoupon.coupon.currency?.toUpperCase()}`
                        : t("subscription.checkout.applied")
                  }
                </p>
                <p className="text-xs text-gray-600">
                  {t("subscription.checkout.duration")} {t(`subscription.checkout.${appliedCoupon.coupon?.duration === "once" ? "once" : appliedCoupon.coupon?.duration === "forever" ? "forever" : "limited"}`)}
                </p>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={removeCoupon}
                className="text-red-600 hover:text-red-800"
              >
                {t("subscription.checkout.remove")}
              </Button>
            </div>
          </div>
        )}

        {couponError && (
          <p className="text-red-500 text-sm">❌ {t(couponError)}</p>
        )}
      </details>

      <SavedPaymentSelector choice={paymentChoice} disabled={loading} />
      {!paymentChoice.selected && <div className="space-y-2">
        <Label htmlFor="nameOnCard">{t('savedPayment.nameOptional')}</Label>
        <Input id="nameOnCard" autoComplete="cc-name" value={nameOnCard} onChange={event => setNameOnCard(event.target.value)} />
      </div>}

      <div className="space-y-2 rounded-xl border p-3 text-sm">
        {appliedCoupon && <div className="flex justify-between gap-3 text-slate-500"><s>{formatPrice(originalPrice)}</s><span>−{formatPrice(discountAmount)}</span></div>}
        <div className="flex justify-between gap-3 font-semibold"><span>{t('subscription.checkout.total')}</span><span>{formatPrice(finalPrice)}</span></div>
      </div>

      {!paymentChoice.selected && <div className="min-w-0 space-y-2">
        <Label>{t("subscription.checkout.cardInformation")}</Label>
        <CardElement options={{ style: cardStyle }} className="p-3 border rounded-md bg-white" />
      </div>}
      <SavePaymentConsent choice={paymentChoice} disabled={loading} subscription />

      </fieldset>
      {unavailable && <p role="alert" className="text-red-500 text-sm">{t("billingRecovery.unavailable")}</p>}
      {error && <p role="alert" className="text-red-500 text-sm">{t(error)}</p>}

      <Button type="submit" className="w-full min-h-11 h-auto whitespace-normal" disabled={!stripe || loading || unavailable}>
        {loading ? t("subscription.checkout.processing") : paidSubscription.current ? t("billingRecovery.resume") : t("subscription.checkout.subscribe", { price: formatPrice(finalPrice) })}
      </Button>
    </form>
  );
}

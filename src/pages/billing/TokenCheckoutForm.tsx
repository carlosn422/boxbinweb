import ExternalCheckoutButton from './ExternalCheckoutButton';
import BillingLegalLinks from './BillingLegalLinks';
import { usesExternalCheckout, finishAppCheckout, checkoutReturnUrl } from '@/lib/externalCheckout';
import { useSavedPaymentChoice, SavedPaymentSelector, SavePaymentConsent } from './SavedPaymentChoice';
import NativePurchaseCheckout from './NativePurchaseCheckout';
import { useNativePaymentsAvailable } from '@/lib/nativePayments';
import { useCheckoutActivity, useCheckoutCardStyle } from './CheckoutPresentation';
import { CardElement, useStripe, useElements } from "@stripe/react-stripe-js";
import { useRef, useState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { v4 as uuid } from "uuid";
import { useAuth } from "@/context/AuthContext";
import { createStripePaymentIntent, creditPurchasedTokens, billingRequest, rememberPaymentMethod } from "@/lib/stripe";
import { useTranslation } from "react-i18next";
import { usePaymentAvailability } from './usePaymentAvailability';
import { Loader2 } from "lucide-react";
import ExpressWalletCheckout, { type WalletConfirmation } from './ExpressWalletCheckout';

type TokenCheckoutFormProps = {
  userId: string;
  packageId: string;
  tokens: number;
  price: number;
  currency?: string;
};

export default function TokenCheckoutForm({
  userId,
  packageId,
  tokens,
  price,
  currency = "usd",
}: TokenCheckoutFormProps) {
  const { t } = useTranslation();
  const nativePayments = useNativePaymentsAvailable();
  const stripe = useStripe();
  const cardStyle = useCheckoutCardStyle();
  const elements = useElements();
  const { currentUser } = useAuth();

  const unavailable = usePaymentAvailability();
  const busy = useRef(false);
  const paymentChoice = useSavedPaymentChoice();
  const [loading, setLoading] = useState(false);
  useCheckoutActivity(loading);
  const [error, setError] = useState<string | null>(null);
  const [nameOnCard, setNameOnCard] = useState("");

  const formatPrice = (priceInCents: number) =>
    new Intl.NumberFormat(undefined, { style: "currency", currency }).format(priceInCents / 100);

  const beginPayment = () => {
    if (!stripe || !elements || unavailable || busy.current || paymentChoice.forgetting) return false;
    busy.current = true;
    setLoading(true);
    setError(null);
    return true;
  };
  const finishPayment = () => { busy.current = false; setLoading(false); };
  const pay = async (wallet?: WalletConfirmation) => {
    if (!stripe || !elements) { finishPayment(); return; }

    try {
      if (!currentUser || currentUser.uid !== userId) throw new Error(t('inventory.sessionRequired'));
      if (wallet) {
        const submitted = await wallet.elements.submit();
        if (submitted.error) throw submitted.error;
      }
      const storageKey = `boxbin-token-payment:${currentUser.id}:${packageId}`;
      let pending: { requestId: string; paymentIntentId?: string; clientSecret?: string };
      try { pending = JSON.parse(localStorage.getItem(storageKey) || 'null') || { requestId: `req_${uuid().replace(/-/g, '')}` }; }
      catch { pending = { requestId: `req_${uuid().replace(/-/g, '')}` }; }
      localStorage.setItem(storageKey, JSON.stringify(pending));
      if (!pending.paymentIntentId || !pending.clientSecret) {
        const intent = await createStripePaymentIntent(packageId, pending.requestId, wallet ? { amount: price, currency } : undefined);
        pending = { ...pending, ...intent };
        localStorage.setItem(storageKey, JSON.stringify(pending));
      }
      const previous = await stripe.retrievePaymentIntent(pending.clientSecret!);
      if (previous.error) throw previous.error;
      if (previous.paymentIntent?.status === 'processing') throw new Error(t('records.paymentPending'));
      if (previous.paymentIntent?.status !== 'succeeded') {
        if (previous.paymentIntent?.status === 'canceled') {
          localStorage.removeItem(storageKey);
          throw new Error(t('records.billingFailed'));
        }
        await billingRequest('configure_token_payment_method', { paymentIntentId: pending.paymentIntentId, savePaymentMethod: !wallet && paymentChoice.save && !paymentChoice.selected, savedPaymentMethodId: !wallet ? paymentChoice.selectedId || undefined : undefined });
        if (wallet && (previous.paymentIntent?.amount !== price || previous.paymentIntent?.currency !== currency)) throw new Error(t('walletCheckout.offerChanged'));
        const result = wallet ? await stripe.confirmPayment({ elements: wallet.elements, clientSecret: pending.clientSecret!,
          confirmParams: { return_url: checkoutReturnUrl('/tokensai') }, redirect: 'if_required',
        }) : await stripe.confirmCardPayment(pending.clientSecret!, {
          payment_method: paymentChoice.selected?.id || { card: elements.getElement(CardElement)!, billing_details: { email: currentUser.email || '', name: nameOnCard || currentUser.displayName || '' } },
        });
        if (result.error) throw result.error;
        if (result.paymentIntent?.status !== 'succeeded') throw new Error(t('records.paymentPending'));
      }
      try { await creditPurchasedTokens(pending.paymentIntentId!); }
      catch { throw new Error(t('records.creditPending')); }
      if (!wallet && paymentChoice.save && !paymentChoice.selected) await rememberPaymentMethod({ paymentIntentId: pending.paymentIntentId! });
      localStorage.removeItem(storageKey);
      if (finishAppCheckout()) return;
      if ((window as any).ReactNativeWebView) {
        (window as any).ReactNativeWebView.postMessage(JSON.stringify({ type: 'TOKENS_PURCHASE_SUCCESS', tokens }));
      } else { window.location.href = '/home'; }
    } catch (err: any) {
      const message = err?.message || t('records.billingFailed');
      setError(message);
      wallet?.event.paymentFailed({ reason: 'fail', message });
    } finally {
      finishPayment();
    }
  };

  if (usesExternalCheckout()) return <ExternalCheckoutButton kind="tokens" priceId={packageId} />;
  if (nativePayments) return <NativePurchaseCheckout key={packageId} kind="tokens" priceId={packageId} />;

  return (
    <form onSubmit={event => { event.preventDefault(); if (beginPayment()) void pay(); }} className="space-y-4">
      <BillingLegalLinks />
      <ExpressWalletCheckout kind="tokens" productId={packageId} name={t('walletCheckout.tokens', { count: tokens })}
        amount={price} currency={currency} disabled={loading || unavailable} onStart={beginPayment} onCancel={finishPayment} onConfirm={pay} />
      <fieldset disabled={loading} className="min-w-0 space-y-4">
      <SavedPaymentSelector choice={paymentChoice} disabled={loading} />
      {!paymentChoice.selected && <div className="space-y-1.5">
        <Label htmlFor="nameOnCard" className="text-xs font-semibold text-slate-700">
          {t('savedPayment.nameOptional')}
        </Label>
        <Input
          id="nameOnCard"
          autoComplete="cc-name"
          value={nameOnCard}
          onChange={(e) => setNameOnCard(e.target.value)}
          placeholder="Jane Doe"
          className="h-9 text-xs rounded-xl border-slate-200"
        />
      </div>}

      <div className="checkout-token-order p-3.5 border border-brand-100 rounded-xl bg-brand-50/60 text-xs">
        <h4 className="font-bold text-slate-900 mb-2">
          {t("aiModals.orderSummary", { defaultValue: "Order Summary" })}
        </h4>
        <div className="flex justify-between text-slate-600 mb-1">
          <span>{t("aiModals.tokensToBuy", { defaultValue: "Tokens to Buy:" })}</span>
          <span className="font-bold text-slate-900">{tokens.toLocaleString()}</span>
        </div>
        <div className="flex justify-between font-bold text-sm text-slate-900 pt-1.5 border-t border-brand-200/60 mt-1.5">
          <span>{t("aiModals.totalToPay", { defaultValue: "Total to Pay:" })}</span>
          <span className="text-brand-700 font-mono">{formatPrice(price)}</span>
        </div>
      </div>

      {!paymentChoice.selected && <div className="space-y-1.5">
        <Label className="text-xs font-semibold text-slate-700">
          {t("aiModals.cardInformation", { defaultValue: "Card Information" })}
        </Label>
        <div className="p-3 border border-slate-200 rounded-xl bg-white shadow-2xs">
          <CardElement
            options={{ style: cardStyle }}
          />
        </div>
      </div>}
      <SavePaymentConsent choice={paymentChoice} disabled={loading} />

      </fieldset>
      {unavailable && <p role="alert" className="text-red-500 text-xs">{t("billingRecovery.unavailable")}</p>}
      {error && <p role="alert" className="text-red-500 text-xs">{error}</p>}

      <Button
        type="submit"
        className="w-full h-9 rounded-xl text-xs font-bold bg-slate-900 hover:bg-slate-800 text-white shadow-xs"
        disabled={!stripe || loading || unavailable}
      >
        {loading ? (
          <span className="flex items-center gap-1.5">
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            <span>{t("aiModals.processingPayment", { defaultValue: "Processing payment..." })}</span>
          </span>
        ) : (
          t("aiModals.buyTokensBtn", {
            tokens: tokens.toLocaleString(),
            price: formatPrice(price),
            defaultValue: `Buy ${tokens} tokens - ${formatPrice(price)}`,
          })
        )}
      </Button>
    </form>
  );
}

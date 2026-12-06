import { Elements, ExpressCheckoutElement, useElements, useStripe } from '@stripe/react-stripe-js';
import type { Stripe, StripeElements, StripeElementsOptions, StripeExpressCheckoutElementConfirmEvent, StripeExpressCheckoutElementOptions } from '@stripe/stripe-js';
import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isReactNativeWebView } from '@/lib/nativeApp';
import { recurringWalletAgreement, type WalletRecurring, type WalletCoupon } from '@/lib/walletAgreement';

export type WalletConfirmation = { elements: StripeElements; event: StripeExpressCheckoutElementConfirmEvent };
type Props = {
  kind: 'tokens' | 'subscription'; productId: string; name: string; amount: number; originalAmount?: number;
  currency: string; recurring?: WalletRecurring; coupon?: WalletCoupon; disabled: boolean;
  onStart: () => boolean; onCancel: () => void; onConfirm: (wallet: WalletConfirmation) => Promise<void>;
};

/** Separate Elements instance: wallet collection must not consume CardElement's form. */
export default function ExpressWalletCheckout(props: Props) {
  const stripe = useStripe();
  const { i18n } = useTranslation();
  const options = useMemo<StripeElementsOptions>(() => ({
    mode: props.kind === 'subscription' ? 'subscription' : 'payment', amount: props.amount, currency: props.currency,
    paymentMethodTypes: ['card'],
    ...(props.kind === 'subscription' ? { setupFutureUsage: 'off_session' as const, paymentMethodCreation: 'manual' as const } : {}),
    locale: i18n.resolvedLanguage === 'es' ? 'es' : 'en',
    appearance: { theme: 'stripe', variables: { borderRadius: '12px' } },
  }), [props.kind, props.amount, props.currency, i18n.resolvedLanguage]);
  // iOS purchases open this web checkout in the external browser.
  if (!stripe || isReactNativeWebView() || !Number.isSafeInteger(props.amount) || props.amount < 0) return null;
  return <Elements stripe={stripe as Stripe} options={options} key={`${props.kind}:${props.productId}:${props.amount}:${props.currency}:${props.coupon?.id || ''}`}>
    <WalletButtons {...props} />
  </Elements>;
}

function WalletButtons(props: Props) {
  const { t } = useTranslation();
  const elements = useElements();
  const [available, setAvailable] = useState(false);
  const opened = useRef(false);
  const confirming = useRef(false);
  const agreement = useMemo(() => props.kind === 'subscription' ? recurringWalletAgreement({
    name: props.name, amount: props.amount, originalAmount: props.originalAmount ?? props.amount,
    recurring: props.recurring, coupon: props.coupon, managementURL: new URL('/subscription', window.location.origin).href,
    billingAgreement: t('walletCheckout.renewal'),
  }) : undefined, [props.kind, props.name, props.amount, props.originalAmount, props.recurring, props.coupon, t]);
  const options = useMemo<StripeExpressCheckoutElementOptions>(() => ({
    buttonHeight: 48, buttonTheme: { applePay: 'black' },
    buttonType: { applePay: props.kind === 'subscription' ? 'subscribe' : 'buy' },
    // Offer Wallet setup too; Stripe still checks device, currency and domain eligibility.
    paymentMethods: { applePay: props.kind === 'subscription' && !agreement ? 'never' : 'always', googlePay: 'never', link: 'never', paypal: 'never', amazonPay: 'never', klarna: 'never' },
    billingAddressRequired: true, emailRequired: true, business: { name: 'BoxBin' },
    // Stripe requires unlimited rows when disabling its overflow menu.
    layout: { maxColumns: 1, maxRows: 0, overflow: 'never' },
    ...(agreement ? { applePay: { recurringPaymentRequest: agreement } } : {}),
  }), [props.kind, agreement]);
  return <div data-wallet-checkout aria-hidden={!available} style={!available ? { height: 0, overflow: 'hidden', margin: 0 } : undefined}>
    <div style={{ pointerEvents: props.disabled ? 'none' : undefined }} aria-disabled={props.disabled}>
      <ExpressCheckoutElement options={options}
        onReady={({ availablePaymentMethods }) => setAvailable(!!availablePaymentMethods?.applePay)}
        onLoadError={() => {
          setAvailable(false);
          if (opened.current && !confirming.current) { opened.current = false; props.onCancel(); }
        }}
        onClick={event => {
          if (!elements || props.disabled || opened.current || !props.onStart()) { event.reject(); return; }
          opened.current = true;
          // Resolve synchronously; Safari requires this within one second.
          event.resolve({ lineItems: [{ name: props.name, amount: props.amount }],
            ...(agreement ? { applePay: { recurringPaymentRequest: agreement } } : {}) });
        }}
        onCancel={() => {
          if (opened.current && !confirming.current) { opened.current = false; props.onCancel(); }
        }}
        onConfirm={async event => {
          if (!elements || confirming.current) { event.paymentFailed({ reason: 'fail' }); return; }
          if (!opened.current && !props.onStart()) { event.paymentFailed({ reason: 'fail' }); return; }
          opened.current = true; confirming.current = true;
          try { await props.onConfirm({ elements, event }); }
          finally { confirming.current = false; opened.current = false; }
        }} />
    </div>
    {available && <p className="my-4 text-center text-xs text-slate-500">{t('walletCheckout.orCard')}</p>}
  </div>;
}

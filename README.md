# React + TypeScript + Vite

This template provides a minimal setup to get React working in Vite with HMR and some ESLint rules.

Currently, two official plugins are available:

- [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react) uses [Babel](https://babeljs.io/) for Fast Refresh
- [@vitejs/plugin-react-swc](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react-swc) uses [SWC](https://swc.rs/) for Fast Refresh

## Expanding the ESLint configuration

If you are developing a production application, we recommend updating the configuration to enable type-aware lint rules:

```js
export default tseslint.config({
  extends: [
    // Remove ...tseslint.configs.recommended and replace with this
    ...tseslint.configs.recommendedTypeChecked,
    // Alternatively, use this for stricter rules
    ...tseslint.configs.strictTypeChecked,
    // Optionally, add this for stylistic rules
    ...tseslint.configs.stylisticTypeChecked,
  ],
  languageOptions: {
    // other options...
    parserOptions: {
      project: ['./tsconfig.node.json', './tsconfig.app.json'],
      tsconfigRootDir: import.meta.dirname,
    },
  },
})
```

You can also install [eslint-plugin-react-x](https://github.com/Rel1cx/eslint-react/tree/main/packages/plugins/eslint-plugin-react-x) and [eslint-plugin-react-dom](https://github.com/Rel1cx/eslint-react/tree/main/packages/plugins/eslint-plugin-react-dom) for React-specific lint rules:

```js
// eslint.config.js
import reactX from 'eslint-plugin-react-x'
import reactDom from 'eslint-plugin-react-dom'

export default tseslint.config({
  plugins: {
    // Add the react-x and react-dom plugins
    'react-x': reactX,
    'react-dom': reactDom,
  },
  rules: {
    // other rules...
    // Enable its recommended typescript rules
    ...reactX.configs['recommended-typescript'].rules,
    ...reactDom.configs.recommended.rules,
  },
})
```
# boxbinweb

## Native Stripe checkout (Binventory)

The web paywall delegates new paid subscriptions and token purchases to the app
when `__BOXBIN_NATIVE_PAYMENTS__.version === 1`. The request contains the product
ID and authenticated user ID, never a client-supplied amount or card details.
Safari and older app binaries retain the web checkout. Existing subscription
upgrades and payment-method maintenance retain their current web flows.

`boxbin-billing` now supports `prepare_native_checkout` and
`complete_native_subscription`. Prices/coupons are read from Stripe; subscriptions
reuse the existing checkout lock and recovery reservation. Native success is
reported only after server token fulfillment or subscription synchronization.
The native operations use the existing checkout tables. Saved-card reuse additionally
requires the migration described below.

Release order: apply the saved-card migration below, deploy the reviewed
`boxbin-billing` function, publish this web
build, then build/install the updated Binventory app. The backend must be released
before a binary advertises native checkout. Current local verification uses mocks;
it does not establish a production charge or device payment. Native build and
Apple Pay setup instructions are in the Binventory README.

Validation:

```sh
npm run test:billing
npx tsc -p tsconfig.copilot.json
npm run build
npm run test:billing:browser
```

## Apple Pay on the web

`ExpressWalletCheckout` adds Stripe's real Express Checkout Element to token and
new-subscription forms. It uses a separate Elements instance from CardElement,
shows Apple Pay only when Stripe reports it available, and keeps manual card
entry available. Native WebViews use the native payment bridge instead.

Tokens retain the same stored PaymentIntent across wallet/card retries. The
server determines the amount and credits only verified payments. Subscription
wallets supply billing details and a PaymentMethod to the existing locked checkout;
`confirmPayment`/`confirmSetup` handle authentication. Paid subscriptions retain a
local recovery record until server synchronization succeeds. Wallet totals are
checked against the server catalog/coupon before creating the payment, and against
the returned invoice before confirming it.

Apple Pay recurring requests include the interval, management URL and renewal
amount. Permanent discounts change the regular amount; once/repeating discounts
use an introductory period ending on the first undiscounted renewal. Requests ask
for merchant tokens; issuance depends on Apple Pay and the issuer. Missing or
unsupported renewal data leaves manual card checkout available.

Publish the reviewed `boxbin-billing` update before the web build. Apple Pay itself
requires no new SQL; saved-card reuse requires the migration below. Use HTTPS and register the checkout domain in the same
Stripe account/environment as the public and server keys. Stripe Elements handles
Apple's web merchant validation: no manually created Merchant Identity Certificate
or Apple portal domain registration is needed for this integration.

### Webhook verification

The current handler expects Snapshot events at:
`https://xfqmknrtozlxoscotcqa.supabase.co/functions/v1/boxbin-billing-webhook`

In Stripe Workbench, select these events:
- `payment_intent.succeeded`
- `customer.subscription.created`, `.updated`, `.deleted`
- `invoice.paid`, `invoice.payment_failed`, `invoice.payment_action_required`

Use the endpoint's signing secret as `STRIPE_WEBHOOK_SECRET` in the corresponding
Supabase environment; test and live endpoint secrets differ. Do not paste secrets
into chat or Git. A read-only check on 2026-12-04 confirmed the deployed endpoint
rejects an unsigned request with HTTP 400 `INVALID_SIGNATURE`. This does not verify
Dashboard registration, the correct signing secret, or successful real deliveries.
Those require Stripe Workbench delivery logs and a test payment matched to its
Supabase receipt/subscription. Never treat an unsigned-request check or mocked
browser test as proof of a working Apple Pay transaction.

References:
- https://docs.stripe.com/elements/express-checkout-element/accept-a-payment
- https://docs.stripe.com/apple-pay/merchant-tokens?pay-element=ece
- https://docs.stripe.com/payments/payment-methods/pmd-registration
- https://docs.stripe.com/webhooks

## Minimal checkout and optional saved cards

Card entry requests only card data, Stripe-required postal details and an optional
name. Coupons are collapsed until needed. The account supplies the email. The
unchecked “Guardar datos y tarjeta para próximas compras” option explicitly
consents to reuse; Apple Pay cards remain managed in Wallet. Subscription renewal
still requires Stripe to retain its payment method even without this optional
consent to display it in other checkouts.

Saved cards and entered billing details stay in Stripe. The server records only
actor/customer references in `billing_payment_customers`, filters cards by the
actor's recorded consent, and returns masked card summaries. Each actor has their
own saved-card list, even when sharing inventory. “Dejar de recordar” removes
checkout reuse consent without detaching a subscription's renewal method.
Payment completion and saving are separate: a failed save retains the existing
payment receipt so retrying does not create a new charge. Automatic selection
uses only a previously consented saved card; consent to save a new card is never
preselected. No PAN or CVC is stored by BoxBin.

Before deploying this feature, manually review/apply
`supabase/migrations/202612040001_saved_payment_customers.sql`, then deploy
`boxbin-billing`, publish the web build and release the corresponding native app.
The mapping table and RPCs are service-role-only. Without this migration/backend,
saved-card controls are unavailable; ordinary manual card checkout remains visible.
The native bridge advertises `savedPaymentMethods: true`; the user chooses reuse
or saving in the web sheet before continuing to the native SDK. Old binaries do
not expose these new options.

Tests cover ownership, consent, renewal-safe forgetting, database permissions,
reusing an existing Stripe customer and retries after save failure. Stripe and
native SDK calls are mocked: verify sandbox payment/authentication, opting in/out,
subsequent reuse and Stripe metadata on a real device before production release.

Reference: https://docs.stripe.com/payments/save-and-reuse

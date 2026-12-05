import type { StripeExpressCheckoutElementOptions } from '@stripe/stripe-js';
type ApplePayRecurringPaymentRequest = NonNullable<NonNullable<StripeExpressCheckoutElementOptions['applePay']>['recurringPaymentRequest']>;

export type WalletRecurring = { interval: string; interval_count?: number };
export type WalletCoupon = { id: string; duration: string; duration_in_months?: number | null };

// Stripe's month/year anchors clamp to the last day of shorter months.
function advance(anchor: Date, unit: string, count: number) {
  const next = new Date(anchor);
  if (unit === 'month' || unit === 'year') {
    const day = next.getUTCDate();
    next.setUTCDate(1);
    next.setUTCMonth(next.getUTCMonth() + count * (unit === 'year' ? 12 : 1));
    const last = new Date(Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, 0)).getUTCDate();
    next.setUTCDate(Math.min(day, last));
  } else next.setUTCDate(next.getUTCDate() + count * (unit === 'week' ? 7 : 1));
  return next;
}

export function recurringWalletAgreement({ name, amount, originalAmount, recurring, coupon, managementURL, billingAgreement, now = new Date() }: {
  name: string; amount: number; originalAmount: number; recurring?: WalletRecurring; coupon?: WalletCoupon;
  managementURL: string; billingAgreement: string; now?: Date;
}): ApplePayRecurringPaymentRequest | undefined {
  if (!recurring || !['day', 'week', 'month', 'year'].includes(recurring.interval)) return;
  const count = recurring.interval_count ?? 1;
  if (!Number.isSafeInteger(count) || count < 1) return;
  const interval = { recurringPaymentIntervalUnit: (recurring.interval === 'week' ? 'day' : recurring.interval) as 'day' | 'month' | 'year',
    recurringPaymentIntervalCount: count * (recurring.interval === 'week' ? 7 : 1) };
  const request: ApplePayRecurringPaymentRequest = { paymentDescription: name, managementURL, billingAgreement,
    regularBilling: { label: name, amount: coupon?.duration === 'forever' ? amount : originalAmount, ...interval } };
  if (!coupon || amount === originalAmount || coupon.duration === 'forever') return request;
  let periods = 1;
  if (coupon.duration === 'repeating') {
    if (!Number.isSafeInteger(coupon.duration_in_months) || (coupon.duration_in_months ?? 0) < 1) return;
    const end = advance(now, 'month', coupon.duration_in_months!);
    while (periods <= 3660 && advance(now, recurring.interval, count * periods) < end) periods++;
    if (periods > 3660) return;
  } else if (coupon.duration !== 'once') return;
  const renews = advance(now, recurring.interval, count * periods);
  request.regularBilling.recurringPaymentStartDate = renews;
  request.trialBilling = { label: name, amount, ...interval, recurringPaymentStartDate: now, recurringPaymentEndDate: renews };
  return request;
}

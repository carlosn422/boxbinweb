const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadTS } = require('./helpers/runtime.cjs');
const { recurringWalletAgreement } = loadTS('src/lib/walletAgreement.ts');
const base = { name: 'BoxBin', amount: 750, originalAmount: 1000, recurring: { interval: 'month', interval_count: 1 }, managementURL: 'https://my.boxbin.app/subscription', billingAgreement: 'Renews', now: new Date('2026-01-31T12:00:00Z') };

test('Apple Pay agreement distinguishes permanent and temporary discounts', () => {
  const forever = recurringWalletAgreement({ ...base, coupon: { id: 'x', duration: 'forever' } });
  assert.equal(forever.regularBilling.amount, 750);
  assert.equal(forever.trialBilling, undefined);
  const once = recurringWalletAgreement({ ...base, coupon: { id: 'x', duration: 'once' } });
  assert.equal(once.regularBilling.amount, 1000);
  assert.equal(once.trialBilling.amount, 750);
  assert.equal(once.regularBilling.recurringPaymentStartDate.toISOString(), '2026-02-28T12:00:00.000Z');
  assert.equal(once.trialBilling.recurringPaymentEndDate.toISOString(), '2026-02-28T12:00:00.000Z');
});

test('limited coupons end on an actual renewal, including yearly plans and clamped monthly anchors', () => {
  const coupon = { id: 'x', duration: 'repeating', duration_in_months: 3 };
  const monthly = recurringWalletAgreement({ ...base, coupon });
  assert.equal(monthly.regularBilling.recurringPaymentStartDate.toISOString(), '2026-04-30T12:00:00.000Z');
  const yearly = recurringWalletAgreement({ ...base, coupon, recurring: { interval: 'year', interval_count: 1 } });
  assert.equal(yearly.regularBilling.recurringPaymentStartDate.toISOString(), '2027-01-31T12:00:00.000Z');
});

test('weekly intervals convert to days and incomplete schedules cannot advertise a renewal', () => {
  const weekly = recurringWalletAgreement({ ...base, recurring: { interval: 'week', interval_count: 2 } });
  assert.equal(weekly.regularBilling.recurringPaymentIntervalUnit, 'day');
  assert.equal(weekly.regularBilling.recurringPaymentIntervalCount, 14);
  assert.equal(recurringWalletAgreement({ ...base, recurring: undefined }), undefined);
  assert.equal(recurringWalletAgreement({ ...base, coupon: { id: 'x', duration: 'repeating' } }), undefined);
});

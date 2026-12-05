import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@/context/AuthContext';
import { openExternalCheckout, type ExternalCheckoutKind } from '@/lib/externalCheckout';

/** One native browser request at a time, with retryable feedback on the selector. */
export function useExternalCheckoutLaunch() {
  const { currentUser } = useAuth();
  const { t } = useTranslation();
  const busy = useRef(false);
  const [opening, setOpening] = useState('');
  const [error, setError] = useState('');
  const open = async (kind: ExternalCheckoutKind, priceId?: string) => {
    if (busy.current || !currentUser) return;
    busy.current = true; setOpening(priceId || kind); setError('');
    try { await openExternalCheckout(kind, currentUser.id, priceId); }
    catch (error) {
      const messages: Record<string, string> = {
        EXTERNAL_CHECKOUT_UPDATE_REQUIRED: 'externalCheckout.updateRequired',
        BILLING_PAYMENTS_RESTRICTED: 'externalCheckout.paymentsRestricted',
        BILLING_RESTRICTIONS_UNAVAILABLE: 'externalCheckout.restrictionsUnavailable',
      };
      setError(t(messages[(error as Error).message] || 'externalCheckout.failed'));
    } finally { busy.current = false; setOpening(''); }
  };
  return { open, opening, error };
}

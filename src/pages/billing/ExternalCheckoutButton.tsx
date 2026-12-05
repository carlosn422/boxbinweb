import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ExternalLink } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { openExternalCheckout, type ExternalCheckoutKind } from '@/lib/externalCheckout';
import { Button } from '@/components/ui/button';
import BillingLegalLinks from './BillingLegalLinks';

export default function ExternalCheckoutButton({ kind, priceId }: { kind: ExternalCheckoutKind; priceId?: string }) {
  const { t } = useTranslation(), { currentUser } = useAuth();
  const busy = useRef(false);
  const [opening, setOpening] = useState(false), [error, setError] = useState('');
  const open = async () => {
    if (busy.current || !currentUser) return;
    busy.current = true; setOpening(true); setError('');
    try { await openExternalCheckout(kind, currentUser.id, priceId); }
    catch (error) {
      const messages: Record<string, string> = {
        EXTERNAL_CHECKOUT_UPDATE_REQUIRED: 'externalCheckout.updateRequired',
        BILLING_PAYMENTS_RESTRICTED: 'externalCheckout.paymentsRestricted',
        BILLING_RESTRICTIONS_UNAVAILABLE: 'externalCheckout.restrictionsUnavailable',
      };
      setError(messages[(error as Error).message] || 'externalCheckout.failed');
    }
    finally { busy.current = false; setOpening(false); }
  };
  return <div className="space-y-4" data-external-checkout>
    <p className="text-sm leading-relaxed">{t('externalCheckout.description')}</p>
    <BillingLegalLinks />
    {error && <p role="alert" className="text-sm text-red-500">{t(error)}</p>}
    <Button type="button" onClick={() => void open()} disabled={opening || !currentUser} className="w-full min-h-12 h-auto whitespace-normal rounded-xl">
      <ExternalLink className="size-4" /> {t(opening ? 'externalCheckout.opening' : 'externalCheckout.continue')}
    </Button>
  </div>;
}

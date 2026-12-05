import { useExternalCheckoutLaunch } from './useExternalCheckoutLaunch';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@/context/AuthContext';
import { type ExternalCheckoutKind } from '@/lib/externalCheckout';
import { Button } from '@/components/ui/button';
import BillingLegalLinks from './BillingLegalLinks';

export default function ExternalCheckoutButton({ kind, priceId }: { kind: ExternalCheckoutKind; priceId?: string }) {
  const { t } = useTranslation(), { currentUser } = useAuth();
  const { open, opening, error } = useExternalCheckoutLaunch();
  return <div className="space-y-4" data-external-checkout>
    {error && <p role="alert" className="text-sm text-red-500">{error}</p>}
    <Button type="button" onClick={() => void open(kind, priceId)} disabled={!!opening || !currentUser} className="w-full min-h-12 h-auto whitespace-normal rounded-xl">
      {t(opening ? 'externalCheckout.opening' : 'externalCheckout.continue')}
    </Button>
    <BillingLegalLinks />
  </div>;
}

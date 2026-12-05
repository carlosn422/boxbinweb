import { useTranslation } from 'react-i18next';
import { LEGAL_LINKS } from '@/config/appLinks';

export default function BillingLegalLinks() {
  const { t } = useTranslation();
  return <div className="flex flex-wrap justify-center gap-x-4 gap-y-1 text-xs leading-relaxed" data-billing-legal>
    <a href={LEGAL_LINKS.iosEula} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center underline underline-offset-4">{t('billingLegal.iosEula')}</a>
    <a href={LEGAL_LINKS.privacy} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center underline underline-offset-4">{t('billingLegal.privacy')}</a>
    <a href={LEGAL_LINKS.terms} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center underline underline-offset-4">{t('permissions.terms')}</a>
  </div>;
}

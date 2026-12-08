import { ArrowRight, Check, ShieldCheck } from 'lucide-react';
import { BoxBinLogo } from '@/components/brand/BoxBinLogo';
import { useTranslation } from 'react-i18next';
import './checkout-sheet.css';

type PaywallOffer = { id: string; name: string; price: string; interval?: string; detail: string; benefits: string[] };

export default function BillingPaywall({ title, subtitle, offers, selected, onSelect, selectLabel, selectedLabel, footnote, disabled = false }: {
  title: string; subtitle: string; offers: PaywallOffer[]; selected: string;
  onSelect: (id: string) => void; selectLabel: string; selectedLabel?: string; footnote: string; disabled?: boolean;
}) {
  const { t } = useTranslation();
  return <section className="billing-paywall">
    <div className="paywall-brand"><BoxBinLogo size={56} upright /><span>BoxBin</span></div>
    <h1>{title}</h1>
    <p className="paywall-subtitle">{subtitle}</p>
    <div className="paywall-offers" data-single={offers.length === 1}>
      {offers.map(offer => <article key={offer.id} className="paywall-offer" data-offer-id={offer.id} data-selected={selected === offer.id}>
        <div className="paywall-offer-heading"><h2>{offer.name}</h2><span className="paywall-selection" aria-hidden="true">{selected === offer.id && <Check size={17} strokeWidth={3} />}</span></div>
        <p className="paywall-offer-detail">{offer.detail}</p>
        <div className="paywall-price"><strong>{offer.price}</strong>{offer.interval && <span>/{offer.interval}</span>}</div>
        <ul>{offer.benefits.map((benefit, index) => <li key={index}><Check size={15} />{benefit}</li>)}</ul>
        <button type="button" disabled={disabled} onClick={() => onSelect(offer.id)} aria-label={selected === offer.id && selectedLabel ? selectedLabel : selectLabel} className="paywall-choose">{selected === offer.id && selectedLabel ? selectedLabel : selectLabel}<ArrowRight size={17} /></button>
      </article>)}
    </div>
    <p className="paywall-footnote">{footnote}</p>
    <div className="paywall-security"><ShieldCheck size={15} /><span>{t('billingSheet.stripeSecure')}</span></div>
  </section>;
}

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@/context/AuthContext';
import { billingRequest } from '@/lib/stripe';

export type SavedCard = { id: string; brand: string; last4: string; expMonth: number; expYear: number; name: string; country: string; postalCode: string };
export function useSavedPaymentChoice(selectFirst = true) {
  const { currentUser } = useAuth();
  const actor = currentUser?.id;
  const [data, setData] = useState<{ actor?: string; methods: SavedCard[]; available: boolean }>({ methods: [], available: false });
  const [selectedId, setSelectedId] = useState('');
  const [save, setSave] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [forgetting, setForgetting] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => {
    let alive = true;
    setSelectedId(''); setSave(false); setError(false);
    if (!actor) return;
    void billingRequest('saved_payment_methods').then(result => {
      if (!alive) return;
      setData({ actor, methods: result.methods || [], available: true });
      setSelectedId(selectFirst ? result.methods?.[0]?.id || '' : '');
    }).catch(() => { if (alive) setData({ actor, methods: [], available: false }); });
    return () => { alive = false; };
  }, [actor, refresh, selectFirst]);
  const methods = data.actor === actor ? data.methods : [];
  const selected = methods.find(method => method.id === selectedId);
  return { methods, selected, selectedId: selected?.id || '', setSelectedId, save, setSave,
    available: data.actor === actor && data.available, forgetting, error,
    forget: async () => {
      if (!selected || forgetting) return;
      setForgetting(true); setError(false);
      try { await billingRequest('forget_payment_method', { paymentMethodId: selected.id }); setRefresh(value => value + 1); }
      catch { setError(true); }
      finally { setForgetting(false); }
    },
  };
}
export type SavedPaymentChoiceState = ReturnType<typeof useSavedPaymentChoice>;
export function SavedPaymentSelector({ choice, disabled }: { choice: SavedPaymentChoiceState; disabled: boolean }) {
  const { t } = useTranslation();
  if (!choice.methods.length) return null;
  return <div className="space-y-2">
    <label htmlFor="savedPaymentMethod" className="text-sm font-medium">{t('savedPayment.method')}</label>
    <select id="savedPaymentMethod" className="w-full min-h-11 rounded-xl border p-3" value={choice.selectedId}
      disabled={disabled || choice.forgetting} onChange={event => { choice.setSelectedId(event.target.value); choice.setSave(false); }}>
      {choice.methods.map(card => <option key={card.id} value={card.id}>{card.brand.toUpperCase()} ···· {card.last4} · {String(card.expMonth).padStart(2, '0')}/{card.expYear}</option>)}
      <option value="">{t('savedPayment.newCard')}</option>
    </select>
    {choice.selected && <div className="flex items-center justify-between gap-3 text-xs text-slate-500">
      <span>{choice.selected.name}</span>
      <button type="button" className="underline" disabled={disabled || choice.forgetting} onClick={() => void choice.forget()}>{t('savedPayment.forget')}</button>
    </div>}
    {choice.error && <p role="alert" className="text-sm text-red-500">{t('savedPayment.forgetFailed')}</p>}
  </div>;
}
export function SavePaymentConsent({ choice, disabled, subscription = false }: { choice: SavedPaymentChoiceState; disabled: boolean; subscription?: boolean }) {
  const { t } = useTranslation();
  return <div className="space-y-2">
    {!choice.selected && <label className="flex items-start gap-3 text-sm" htmlFor="savePaymentMethod">
      <input id="savePaymentMethod" type="checkbox" className="mt-1 shrink-0" checked={choice.save}
        disabled={disabled || !choice.available} onChange={event => choice.setSave(event.target.checked)} />
      <span>{t('savedPayment.save')}<span className="block mt-1 text-xs text-slate-500">{t(choice.available ? 'savedPayment.secure' : 'savedPayment.unavailable')}</span></span>
    </label>}
    {subscription && <p className="text-xs leading-relaxed text-slate-500">{t('savedPayment.renewal')}</p>}
  </div>;
}

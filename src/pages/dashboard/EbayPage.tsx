import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, ExternalLink, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { useAuth } from '@/context/AuthContext';
import { supabase } from '@/lib/supabase';
import { readInventoryRows } from '@/services/inventoryService';
import { useEbayMarketplace } from '@/hooks/useEbayMarketplace';
import { ebayMessage, type EbayChoice, type EbayDraft } from '@/services/ebayService';
import { saleQuantity } from '@/lib/itemSales';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

type Item = { id: string; name: string; description?: string; quantity?: number; cuantity?: string; sale_price?: string; value?: string; imageUrl?: string };
const fieldClass = 'w-full rounded-xl border border-slate-200 bg-white p-3 text-sm';
export default function EbayPage() {
  const { currentUser } = useAuth(), { t } = useTranslation(), navigate = useNavigate();
  const owner = currentUser?.uid;
  const m = useEbayMarketplace(supabase, owner);
  const [items, setItems] = useState<Item[]>([]), [query, setQuery] = useState(''), [postal, setPostal] = useState('');
  const [params, setParams] = useSearchParams();
  useEffect(() => {
    const result = params.get('ebay'); if (!result) return;
    if (result !== 'connected') toast.error(t(result === 'canceled' ? 'ebay.canceledCallback' : 'ebay.failedCallback'));
    setParams({}, { replace: true });
  }, [params, setParams, t]);
  useEffect(() => {
    let active = true; setItems([]);
    if (owner) readInventoryRows<Item>('items', owner).then(rows => { if (active) setItems(rows.map(item => ({ ...item, imageUrl: item.imageUrl && !item.imageUrl.includes('://') ? supabase.storage.from('binventory-storage').getPublicUrl(item.imageUrl).data.publicUrl : item.imageUrl }))); }).catch(() => { if (active) toast.error(t('sales.loadError')); });
    return () => { active = false; };
  }, [owner, m.status?.lastSync, t]);
  const available = useMemo(() => items.filter(i => saleQuantity(i) > 0 && !m.status?.listings.some(l => l.item_id === i.id && l.state !== 'draft')), [items, m.status]);
  const update = (key: keyof EbayDraft, value: unknown) => m.setDraft(d => d ? { ...d, [key]: value } : d);
  const select = (label: string, value: string, choices: EbayChoice[], change: (value: string) => void) => <label className="block space-y-1 text-sm font-semibold">{label}<select className={fieldClass} value={value} disabled={m.busy} onChange={e => change(e.target.value)}><option value="">{t('ebay.select')}</option>{choices.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>;
  const connect = async () => { const result = await m.run<{ url: string }>('connect', { destination: 'web' }); if (result) window.location.assign(result.url); };
  const policiesUrl = m.status?.environment === 'sandbox' ? 'https://www.sandbox.ebay.com/bp/manage' : 'https://www.ebay.com/bp/manage';
  return <main className="mx-auto max-w-4xl space-y-5 p-4 pb-28 sm:p-6">
    <Button variant="ghost" onClick={() => navigate('/sales')}><ArrowLeft className="mr-2 h-4 w-4" />{t('ebay.back')}</Button>
    <header><h1 className="text-3xl font-bold">{t('ebay.title')}</h1><p className="mt-2 text-sm text-slate-600">{t('ebay.subtitle')}</p></header>
    {m.error != null && <div role="alert" className="rounded-2xl border border-red-200 bg-red-50 p-4 text-sm whitespace-pre-line">{ebayMessage(m.error, t)}<Button variant="outline" className="mt-3 block" disabled={m.busy} onClick={() => void m.refresh()}>{t('ebay.retry')}</Button></div>}
    {!m.status && !m.error && <p role="status">{t('ebay.loading')}</p>}
    {m.status && <section className="rounded-3xl border border-slate-200 bg-white p-5 space-y-4">
      {!m.status.configured ? <p>{t('ebay.pending')}</p> : <>
        {m.status.environment === 'sandbox' && <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">{t('ebay.sandbox')}</p>}
        <h2 className="font-bold">{m.status.connected ? `${t('ebay.connected')}${m.status.username ? ` · ${m.status.username}` : ''}` : t('ebay.connect')}</h2>
        <div className="flex flex-wrap gap-2">
          <Button disabled={m.busy} onClick={() => void connect()}>{t(m.status.connected ? 'ebay.reconnect' : 'ebay.connect')}</Button>
          {m.status.connected && <><Button variant="outline" disabled={m.busy} onClick={() => void m.mutate('sync').then(ok => { if (ok) toast.success(t('ebay.syncDone')); })}><RefreshCw className="mr-2 h-4 w-4" />{t('ebay.sync')}</Button><Button variant="ghost" disabled={m.busy} onClick={() => { if (window.confirm(t('ebay.disconnectConfirm'))) void m.mutate('disconnect'); }}>{t('ebay.disconnect')}</Button></>}
        </div>
        {m.status.connected && <p className="text-xs text-slate-500">{t('ebay.lastSync')}: {m.status.lastSync ? new Date(m.status.lastSync).toLocaleString() : t('ebay.never')}</p>}
        {m.status.syncError && <p className="text-sm text-red-700">{t(`ebay.errors.${m.status.syncError}`, { defaultValue: t('ebay.errors.EBAY_UNAVAILABLE') })}</p>}
      </>}
    </section>}
    {m.status?.connected && <>
      <section className="rounded-3xl border border-slate-200 bg-white p-5 space-y-4">
        <h2 className="font-bold">{t('ebay.listings')}</h2>
        <p className="text-xs text-slate-600">{t('ebay.manageHelp')}</p>
        {!m.status.listings.length && <p className="text-sm text-slate-500">{t('ebay.noListings')}</p>}
        {m.status.listings.map(l => <article key={l.id} className="border-t py-3 space-y-2"><p className="font-semibold">{items.find(i => i.id === l.item_id)?.name || t('sales.title')}</p><p className="text-sm text-slate-600">{t(`ebay.${l.state}`)}</p><div className="flex flex-wrap gap-2">
          {l.listing_id && <a className="inline-flex items-center gap-1 text-sm underline p-2" target="_blank" rel="noopener noreferrer" href={`https://${m.status?.environment === 'sandbox' ? 'www.sandbox' : 'www'}.ebay.com/itm/${encodeURIComponent(l.listing_id)}`}>{t('ebay.view')}<ExternalLink className="h-3 w-3" /></a>}
          {l.state === 'publishing' && <><Button disabled={m.busy} onClick={() => { if (window.confirm(t('ebay.publishConfirm'))) void m.mutate('resume', { listingId: l.id, confirm: true }); }}>{t('ebay.resume')}</Button><Button variant="outline" disabled={m.busy} onClick={() => void m.mutate('resetDraft', { listingId: l.id })}>{t('ebay.editDraft')}</Button></>}
          {['active','publishing'].includes(l.state) && <Button variant="outline" disabled={m.busy} onClick={() => { if (window.confirm(t('ebay.withdrawConfirm'))) void m.mutate('withdraw', { listingId: l.id }); }}>{t('ebay.withdraw')}</Button>}
        </div></article>)}
      </section>
      <section className="rounded-3xl border border-slate-200 bg-white p-5 space-y-5">
        <h2 className="text-lg font-bold">{t('ebay.publish')}</h2>
        {select(t('ebay.chooseItem'), m.itemId, available.map(i => ({ id: i.id, name: `${i.name} · ${saleQuantity(i)}` })), id => { const item = items.find(i => i.id === id); if (item) { m.chooseItem(id, item); setQuery(item.name.slice(0, 80)); } else m.setDraft(null); })}
        {!available.length && <p>{t('ebay.nothing')}</p>}
        {m.draft && <form className="space-y-4" onSubmit={e => { e.preventDefault(); if (window.confirm(t('ebay.publishConfirm'))) void m.mutate('publish', { itemId: m.itemId, draft: m.draft, confirm: true }).then(ok => { if (ok) toast.success(t('ebay.publishSuccess')); }); }}>
          <label className="block space-y-1 text-sm font-semibold">{t('ebay.itemTitle')}<Input required maxLength={80} disabled={m.busy} value={m.draft.title} onChange={e => update('title', e.target.value)} /></label>
          <label className="block space-y-1 text-sm font-semibold">{t('ebay.description')}<textarea required maxLength={5000} className={fieldClass} disabled={m.busy} value={m.draft.description} onChange={e => update('description', e.target.value)} /></label>
          <div className="grid grid-cols-2 gap-3">{(['quantity','price'] as const).map(key => <label key={key} className="block space-y-1 text-sm font-semibold">{t(`ebay.${key}`)}<Input required inputMode={key === 'price' ? 'decimal' : 'numeric'} disabled={m.busy} value={m.draft![key]} onChange={e => update(key, e.target.value)} /></label>)}</div>
          <p className="text-xs text-slate-500">{t('ebay.stockHelp')}</p>
          <label className="block text-sm font-semibold">{t('ebay.categorySearch')}<div className="flex gap-2 mt-1"><Input value={query} maxLength={80} disabled={m.busy} onChange={e => setQuery(e.target.value)} /><Button type="button" variant="outline" disabled={m.busy || query.trim().length < 2} onClick={() => void m.searchCategories(query)}>{t('ebay.search')}</Button></div></label>
          {select(t('ebay.category'), m.draft.categoryId, m.categories, id => void m.selectCategory(id))}
          {m.details && <>
            {select(t('ebay.condition'), m.draft.condition, m.details.conditions, value => update('condition', value))}
            <label className="block space-y-1 text-sm font-semibold">{t('ebay.conditionDescription')}<Input value={m.draft.conditionDescription} disabled={m.busy} onChange={e => update('conditionDescription', e.target.value)} /></label>
            {m.details.aspects.map((aspect, index) => <label key={aspect.name} className="block space-y-1 text-sm font-semibold">{aspect.name}{aspect.required ? ` · ${t('ebay.required')}` : ''}{aspect.selectionOnly ? <select className={fieldClass} value={m.draft!.aspects[aspect.name]?.[0] || ''} required={aspect.required} disabled={m.busy} onChange={e => update('aspects', { ...m.draft!.aspects, [aspect.name]: e.target.value ? [e.target.value] : [] })}><option value="">{t('ebay.select')}</option>{aspect.values.map(value => <option key={value}>{value}</option>)}</select> : <><Input list={`ebay-aspect-${index}`} required={aspect.required} disabled={m.busy} value={m.draft!.aspects[aspect.name]?.[0] || ''} onChange={e => update('aspects', { ...m.draft!.aspects, [aspect.name]: e.target.value ? [e.target.value] : [] })} /><datalist id={`ebay-aspect-${index}`}>{aspect.values.map(value => <option key={value} value={value} />)}</datalist></>}</label>)}
          </>}
          <div className="space-y-2"><p className="text-sm font-semibold">{t('ebay.images')}</p><div className="flex flex-wrap gap-2">{m.draft.imageUrls.map(url => <img key={url} src={url} alt={m.draft!.title} className="h-28 w-28 rounded-xl object-cover" />)}</div><p className="text-xs text-slate-500">{t('ebay.photoHelp')}</p></div>
          {m.options && <>
            {(!m.options.payment.length || !m.options.returns.length || !m.options.shipping.length) && <p className="text-sm text-amber-800">{t('ebay.policiesMissing')} <a href={policiesUrl} target="_blank" rel="noopener noreferrer" className="underline">{t('ebay.openPolicies')}</a></p>}
            {select(t('ebay.payment'), m.draft.paymentPolicyId, m.options.payment, v => update('paymentPolicyId', v))}
            {select(t('ebay.shipping'), m.draft.fulfillmentPolicyId, m.options.shipping, v => update('fulfillmentPolicyId', v))}
            {select(t('ebay.returns'), m.draft.returnPolicyId, m.options.returns, v => update('returnPolicyId', v))}
            {select(t('ebay.location'), m.draft.location, m.options.locations, v => update('location', v))}
            <label className="block text-sm font-semibold">{t('ebay.postalCode')}<div className="flex flex-wrap gap-2 mt-1"><Input className="w-40" value={postal} disabled={m.busy} onChange={e => setPostal(e.target.value)} /><Button type="button" variant="outline" disabled={m.busy} onClick={() => void m.createLocation(postal)}>{t('ebay.createLocation')}</Button></div></label>
          </>}
          <Button type="button" variant="ghost" disabled={m.busy} onClick={() => void m.loadOptions()}>{t('ebay.reloadOptions')}</Button>
          <Button type="submit" className="w-full" disabled={m.busy || !m.options || !m.details}>{m.busy ? t('ebay.loading') : t('ebay.publish')}</Button>
        </form>}
      </section>
    </>}
  </main>;
}

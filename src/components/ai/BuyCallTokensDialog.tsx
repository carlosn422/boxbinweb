import { useEffect, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { ArrowRight, Clock3, Info, Loader2, MessageSquare, Phone, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { COPILOT_TOKEN_COSTS } from '@/lib/copilotPlans';
import { callMinutesForTokens, loadCallTokenPackages, type CallTokenPackage } from '@/services/tokenPackages';
import './call-token-dialog.css';

export function BuyCallTokensDialog({ open, onClose, onText, onBuy, voiceBlockCost = COPILOT_TOKEN_COSTS.voiceBlock30s }: {
  open: boolean;
  onClose: () => void;
  onText: () => void;
  onBuy: (priceId?: string) => void;
  voiceBlockCost?: number;
}) {
  const { t, i18n } = useTranslation();
  const [packages, setPackages] = useState<CallTokenPackage[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const buying = useRef(false);
  const blockCost = Number.isFinite(voiceBlockCost) && voiceBlockCost > 0 ? voiceBlockCost : COPILOT_TOKEN_COSTS.voiceBlock30s;
  const number = (value: number) => value.toLocaleString(i18n.language, { maximumFractionDigits: 1 });

  useEffect(() => {
    if (!open) return;
    let active = true;
    buying.current = false;
    const controller = new AbortController();
    setLoading(true); setFailed(false); setPackages([]);
    const timeout = setTimeout(() => {
      if (!active) return;
      active = false; controller.abort(); setFailed(true); setLoading(false);
    }, 15000);
    loadCallTokenPackages(controller.signal).then(result => {
      if (active) setPackages(result);
    }).catch(() => {
      if (active) setFailed(true);
    }).finally(() => {
      clearTimeout(timeout);
      if (active) setLoading(false);
    });
    return () => { active = false; clearTimeout(timeout); controller.abort(); };
  }, [open, attempt]);

  const buy = (id?: string) => {
    if (buying.current) return;
    buying.current = true;
    onBuy(id);
  };

  return <Dialog.Root open={open} onOpenChange={value => { if (!value) onClose(); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="call-token-backdrop" />
      <Dialog.Content className="call-token-dialog" onCloseAutoFocus={event => event.preventDefault()}>
        <div className="call-token-handle" aria-hidden="true" />
        <header className="call-token-header">
          <span><Phone size={17} aria-hidden="true" />{t('buyMinutes.context')}</span>
          <Dialog.Close className="call-token-close" aria-label={t('buyMinutes.close')}><X size={23} /></Dialog.Close>
        </header>
        <div className="call-token-content">
          <Dialog.Title>{t('buyMinutes.title')}</Dialog.Title>
          <Dialog.Description>{t('buyMinutes.subtitle')}</Dialog.Description>
          <h3>{t('buyMinutes.choose')}</h3>
          {loading ? <div className="call-token-feedback" role="status"><Loader2 className="animate-spin" size={22} /><p>{t('buyMinutes.loading')}</p></div>
            : failed ? <div className="call-token-feedback" role="alert"><p>{t('buyMinutes.loadFailed')}</p><button type="button" onClick={() => setAttempt(n => n + 1)}>{t('buyMinutes.retry')}</button></div>
            : packages.length === 0 ? <p role="status">{t('buyMinutes.empty')}</p>
            : packages.map(pack => {
              const minutes = number(callMinutesForTokens(pack.tokens, blockCost));
              const price = new Intl.NumberFormat(i18n.language, { style: 'currency', currency: pack.currency }).format(pack.amount / 100);
              return <button key={pack.id} type="button" className="call-token-pack" onClick={() => buy(pack.id)} aria-label={t('buyMinutes.packageLabel', { minutes, tokens: number(pack.tokens), price })}>
                <span className="call-token-icon"><Clock3 size={24} aria-hidden="true" /></span>
                <span className="call-token-pack-info"><strong>{t('buyMinutes.approxMinutes', { minutes })}</strong><span>{t('buyMinutes.tokens', { tokens: number(pack.tokens) })}</span><b>{price}</b></span>
                <ArrowRight size={22} aria-hidden="true" />
              </button>;
            })}
          <p className="call-token-explanation"><Info size={18} aria-hidden="true" /><span>{t('buyMinutes.estimateNote', { rate: number(blockCost * 2) })}</span></p>
          {!loading && (failed || packages.length === 0) && <button type="button" className="call-token-store" onClick={() => buy()}>{t('buyMinutes.allPackages')}</button>}
          <button type="button" className="call-token-text" onClick={onText}><MessageSquare size={18} aria-hidden="true" />{t('buyMinutes.text')}</button>
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}

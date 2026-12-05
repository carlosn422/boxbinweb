import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { ChevronDown, ExternalLink, FileText, ShieldCheck } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { LEGAL_LINKS } from '@/config/appLinks';
import { isReactNativeWebView } from '@/lib/nativeApp';
import './billing-legal.css';

type Document = 'iosEula' | 'privacy' | 'terms';
type LegalWindow = Window & { __BOXBIN_LEGAL_READER__?: boolean; ReactNativeWebView?: { postMessage(message: string): void } };

export default function BillingLegalLinks() {
  const { t } = useTranslation();
  const [error, setError] = useState('');
  const request = useRef<string | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const trigger = useRef<HTMLAnchorElement | null>(null);
  useEffect(() => {
    const result = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (detail?.requestId !== request.current) return;
      clearTimeout(timer.current);
      if (detail.status === 'error') { setError('billingLegal.failed'); trigger.current?.focus(); }
    };
    window.addEventListener('boxbin:legal-document-result', result);
    return () => { clearTimeout(timer.current); window.removeEventListener('boxbin:legal-document-result', result); };
  }, []);
  const open = (event: MouseEvent<HTMLAnchorElement>, document: Document) => {
    setError('');
    if (!isReactNativeWebView()) return;
    event.preventDefault();
    const bridge = window as LegalWindow;
    if (!bridge.__BOXBIN_LEGAL_READER__) { setError('billingLegal.updateRequired'); return; }
    clearTimeout(timer.current);
    request.current = crypto.randomUUID(); trigger.current = event.currentTarget;
    timer.current = setTimeout(() => setError('billingLegal.failed'), 10000);
    try { bridge.ReactNativeWebView!.postMessage(JSON.stringify({ type: 'OPEN_LEGAL_DOCUMENT', document, requestId: request.current })); }
    catch { clearTimeout(timer.current); setError('billingLegal.failed'); }
  };
  return <details className="billing-legal" data-billing-legal>
    <summary><ShieldCheck size={16} aria-hidden /><span>{t('billingLegal.title')}</span><ChevronDown size={16} className="billing-legal-chevron" aria-hidden /></summary>
    <div className="billing-legal-content">
      <p>{t(isReactNativeWebView() ? 'billingLegal.nativeHint' : 'billingLegal.browserHint')}</p>
      {(['privacy', 'terms', 'iosEula'] as const).map(document => <a key={document} href={LEGAL_LINKS[document]}
        target="_blank" rel="noopener noreferrer" onClick={event => open(event, document)}>
        <FileText size={18} aria-hidden />
        <span><strong>{t(`billingLegal.${document}`)}</strong><small>{t(`billingLegal.${document}Description`)}</small></span>
        <ExternalLink size={15} aria-hidden />
      </a>)}
      {error && <p role="alert" className="billing-legal-error">{t(error)}</p>}
    </div>
  </details>;
}

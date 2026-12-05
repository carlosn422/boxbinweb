import { createContext, useContext, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { LockKeyhole, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { isReactNativeWebView } from '@/lib/nativeApp';
import { returnToBoxBin } from '@/lib/externalCheckout';
import { BoxBinLogo } from '@/components/brand/BoxBinLogo';
import './checkout-sheet.css';

const CheckoutActivity = createContext<(busy: boolean) => void>(() => {});
const CheckoutDark = createContext(false);

export function useCheckoutCardStyle() {
  const dark = useContext(CheckoutDark);
  return { base: { fontSize: '16px', color: dark ? '#f5f5f7' : '#1e293b', '::placeholder': { color: dark ? '#929299' : '#94a3b8' } }, invalid: { color: dark ? '#ff8d8d' : '#dc2626' } };
}

export function useCheckoutActivity(busy: boolean) {
  const report = useContext(CheckoutActivity);
  useEffect(() => { report(busy); return () => report(false); }, [busy, report]);
}

export function prefersCheckoutSheet() {
  return isReactNativeWebView() || window.matchMedia('(max-width: 767px)').matches
    || /iPhone|iPod|iPad/.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

/** One mounted payment form: changing orientation must never reset Stripe Elements. */
export default function CheckoutPresentation({ children, title, description, summary, onDismiss: dismissLocal, busy = false, desktopDialog = false }: {
  children: ReactNode;
  title: string;
  description?: string;
  summary?: { price: string; note: string };
  onDismiss: () => void;
  busy?: boolean;
  desktopDialog?: boolean;
}) {
  const { t } = useTranslation();
  const onDismiss = window.location.pathname === '/app-checkout' ? returnToBoxBin : dismissLocal;
  const [sheet] = useState(prefersCheckoutSheet);
  const [formBusy, setFormBusy] = useState(false);
  const locked = busy || formBusy;
  const modal = sheet || desktopDialog;
  const contentRef = useRef<HTMLDivElement>(null);
  const opener = useRef(document.activeElement as HTMLElement | null);
  const [viewport, setViewport] = useState({ height: window.visualViewport?.height ?? window.innerHeight, top: window.visualViewport?.offsetTop ?? 0 });

  // Stripe renders bank authentication outside this portal. Keep its frames
  // interactive while making the underlying application inert and unscrollable.
  useEffect(() => {
    if (!modal) return;
    const background = [...document.querySelectorAll<HTMLElement>('#root, [data-slot="dialog-content"]')]
      .filter(node => node !== contentRef.current && !node.contains(contentRef.current));
    const previous = background.map(node => node.inert);
    background.forEach(node => { node.inert = true; });
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      background.forEach((node, index) => { node.inert = previous[index]; });
      document.body.style.overflow = overflow;
    };
  }, [modal]);

  useEffect(() => {
    if (!modal || !locked) return;
    // A parent plan-selection dialog may have disabled outside pointer events.
    const previous = document.body.style.pointerEvents;
    document.body.style.pointerEvents = 'auto';
    return () => { document.body.style.pointerEvents = previous; };
  }, [modal, locked]);

  useEffect(() => {
    if (!sheet) return;
    const update = () => setViewport({ height: window.visualViewport?.height ?? window.innerHeight, top: window.visualViewport?.offsetTop ?? 0 });
    window.visualViewport?.addEventListener('resize', update);
    window.visualViewport?.addEventListener('scroll', update);
    window.addEventListener('resize', update);
    return () => {
      window.visualViewport?.removeEventListener('resize', update);
      window.visualViewport?.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, [sheet]);

  useEffect(() => {
    if (!modal) return;
    const dismiss = () => { if (!locked) onDismiss(); };
    window.addEventListener('boxbin:close-checkout', dismiss);
    if (isReactNativeWebView()) {
      (window as any).ReactNativeWebView.postMessage(JSON.stringify({ type: 'CHECKOUT_SHEET_STATE', open: true, busy: locked }));
    }
    return () => window.removeEventListener('boxbin:close-checkout', dismiss);
  }, [modal, locked, onDismiss]);

  useEffect(() => () => {
    if (modal && isReactNativeWebView()) {
      (window as any).ReactNativeWebView.postMessage(JSON.stringify({ type: 'CHECKOUT_SHEET_STATE', open: false, busy: false }));
    }
  }, [modal]);

  const form = <CheckoutActivity.Provider value={setFormBusy}><CheckoutDark.Provider value={modal}>{children}</CheckoutDark.Provider></CheckoutActivity.Provider>;
  if (!modal) return form;

  return <Dialog.Root open modal={false} onOpenChange={open => { if (!open && !locked) onDismiss(); }}>
    <Dialog.Portal>
      <div className="checkout-backdrop" aria-hidden="true" />
      <Dialog.Content
        ref={contentRef}
        className={`checkout-modal ${sheet ? 'checkout-sheet' : 'checkout-desktop-dialog'}`}
        style={sheet ? { '--checkout-height': `${viewport.height}px`, '--checkout-top': `${viewport.top}px` } as CSSProperties : undefined}
        aria-busy={locked}
        aria-modal="true"
        onOpenAutoFocus={event => { event.preventDefault(); contentRef.current?.focus(); }}
        onCloseAutoFocus={event => { event.preventDefault(); if (opener.current?.isConnected) opener.current.focus(); }}
        onEscapeKeyDown={event => { if (locked) event.preventDefault(); }}
        onInteractOutside={event => event.preventDefault()}
      >
        {sheet && <div className="checkout-handle" aria-hidden="true" />}
        <header className="checkout-sheet-header">
          <Dialog.Close className="checkout-sheet-close" disabled={locked} aria-label={t('billingSheet.close')}><X size={22} /></Dialog.Close>
          <span className="checkout-sheet-wordmark"><LockKeyhole size={17} />{t('billingSheet.securePurchase')}</span>
        </header>
        <div className="checkout-sheet-scroll">
          <div className="checkout-product">
            <BoxBinLogo size={72} upright />
            <Dialog.Title>{description || title}</Dialog.Title>
            <Dialog.Description>{description ? title : t('subscription.securePayment')}</Dialog.Description>
          </div>
          {summary && <div className="checkout-purchase-summary"><strong>{summary.price}</strong><p>{summary.note}</p><span><LockKeyhole size={13} />{t('billingSheet.stripeSecure')}</span></div>}
          <div className="checkout-payment-content">{form}</div>
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}

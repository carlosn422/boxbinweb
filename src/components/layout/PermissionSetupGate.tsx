import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Mic, ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { finishPermissionSetup, microphonePermission, needsPermissionSetup, requestStartupPermissions } from '@/services/appPermissions';

export function PermissionSetupGate({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const [initial, setInitial] = useState<boolean | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('checking');
  const requesting = useRef(false);
  const manual = useRef(false);
  useEffect(() => {
    let live = true;
    void needsPermissionSetup().then(needed => {
      if (!live) return;
      setInitial(needed);
      setOpen(needed);
    });
    const show = () => { manual.current = true; setOpen(true); setStatus('checking'); };
    window.addEventListener('boxbin:permissions', show);
    return () => { live = false; window.removeEventListener('boxbin:permissions', show); };
  }, []);
  useEffect(() => {
    if (!open) return;
    let live = true;
    let detach: (() => void) | undefined;
    const apply = (state: PermissionState | 'unknown') => {
      if (!live) return;
      if (state === 'granted') {
        finishPermissionSetup();
        if (!manual.current) { setInitial(false); setOpen(false); }
      }
      setStatus(state === 'granted' ? 'granted' : state === 'denied' ? 'settings' : '');
    };
    const check = () => { void microphonePermission().then(apply); };
    // Reflect changes made in the address bar without asking for the mic again.
    void (async () => {
      try {
        const permission = await navigator.permissions.query({ name: 'microphone' as PermissionName });
        if (!live) return;
        apply(permission.state);
        const changed = () => apply(permission.state);
        permission.addEventListener('change', changed);
        detach = () => permission.removeEventListener('change', changed);
      } catch { apply('unknown'); }
    })();
    window.addEventListener('focus', check);
    return () => { live = false; detach?.(); window.removeEventListener('focus', check); };
  }, [open]);
  const close = () => {
    manual.current = false;
    finishPermissionSetup(); setInitial(false); setOpen(false);
  };
  const configure = async () => {
    if (requesting.current) return;
    requesting.current = true; setBusy(true);
    try {
      const granted = await requestStartupPermissions();
      setStatus(granted ? 'granted' : 'settings');
    } finally { requesting.current = false; setBusy(false); }
  };
  return <>
    {initial === false && children}
    {initial === null && <div role="status" className="flex min-h-screen items-center justify-center">{t('messages.loading')}</div>}
    <Dialog open={open} onOpenChange={value => { if (!value) close(); }}>
      <DialogContent closeLabel={t('permissions.close')} className="max-h-[90dvh] overflow-y-auto rounded-2xl bg-white text-slate-900 sm:max-w-lg" onInteractOutside={e => e.preventDefault()}>
        <ShieldCheck className="size-9 text-brand-600" />
        <DialogTitle>{t('permissions.title')}</DialogTitle>
        <DialogDescription>{t('permissions.intro')}</DialogDescription>
        <div className="flex items-start gap-3 rounded-xl bg-slate-50 p-4">
          <Mic className="mt-1 size-5 shrink-0" /><div><p className="font-semibold">{t('permissions.microphone')}</p><p className="mt-1 text-sm text-slate-600">{t('permissions.audioUse')}</p></div>
        </div>
        <p className="text-sm text-slate-600">{t('permissions.files')}</p>
        <p className="text-sm text-slate-600">{t('permissions.browser')}</p>
        <div className="flex flex-wrap gap-4 text-sm text-brand-700 underline">
          <a href="https://boxbin.io/privacy-policy/" target="_blank" rel="noreferrer">{t('permissions.privacy')}</a>
          <a href="https://boxbin.io/terms-of-service/" target="_blank" rel="noreferrer">{t('permissions.terms')}</a>
        </div>
        {status && <p role="status" className="rounded-xl bg-amber-50 p-3 text-sm text-amber-950">{t(`permissions.${status}`)}</p>}
        {!status && <Button disabled={busy} onClick={() => void configure()}>{t(busy ? 'permissions.configuring' : 'permissions.configure')}</Button>}
        {status === 'settings' && <Button variant="outline" onClick={() => void microphonePermission().then(state => setStatus(state === 'granted' ? 'granted' : 'settings'))}>{t('permissions.check')}</Button>}
        <Button variant="ghost" onClick={close}>{t(status ? 'permissions.continue' : 'permissions.skip')}</Button>
      </DialogContent>
    </Dialog>
  </>;
}

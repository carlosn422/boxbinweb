import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Loader2 } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { matchesPasswordRecoverySession } from '@/lib/passwordRecovery';
import { emailAuthErrorKey, isStrongPassword } from '@/lib/emailAuth';
import { BoxBinBrand } from '@/components/brand/BoxBinLogo';
import { LanguageSelector } from '@/components/layout/LanguageSelector';
import EmailAuthForm, { authInputClass, authSubmitClass } from './EmailAuthForm';

export default function ResetPasswordPage() {
  const { t } = useTranslation();
  const [state, setState] = useState<'checking' | 'ready' | 'expired' | 'success'>('checking');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  useEffect(() => {
    let alive = true;
    async function check() {
      try {
        const { data, error } = await supabase.auth.getSession();
        if (error || !matchesPasswordRecoverySession(data.session?.access_token)) throw new Error('Invalid recovery');
        const { data: user, error: userError } = await supabase.auth.getUser();
        if (userError || !user.user) throw new Error('Expired recovery');
        if (alive) setState('ready');
      } catch { if (alive) setState('expired'); }
    }
    void check();
    return () => { alive = false; };
  }, []);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (inFlight.current || state !== 'ready') return;
    if (!isStrongPassword(password)) { setError('emailAuth.weakPassword'); return; }
    if (password !== confirm) { setError('emailAuth.mismatch'); return; }
    inFlight.current = true; setBusy(true); setError('');
    try {
      // A different tab may have switched accounts since opening this form.
      const { data } = await supabase.auth.getSession();
      if (!matchesPasswordRecoverySession(data.session?.access_token)) { setState('expired'); return; }
      const { error } = await supabase.auth.updateUser({ password });
      if (error) throw error;
      setPassword(''); setConfirm(''); setState('success');
      await supabase.auth.signOut({ scope: 'local' });
    } catch (e) { setError(emailAuthErrorKey(e)); }
    finally { inFlight.current = false; setBusy(false); }
  }
  return <div className="min-h-screen bg-slate-50 px-6 py-8">
    <header className="mx-auto max-w-6xl flex items-center justify-between gap-4"><BoxBinBrand className="h-10 w-auto" /><LanguageSelector /></header>
    <main className="mx-auto mt-12 w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 sm:p-9 shadow-sm">
      <BoxBinBrand className="mx-auto h-11 w-auto mb-5" />
      <h1 className="text-center text-2xl font-bold text-slate-900">{t('emailAuth.resetTitle')}</h1>
      {state === 'checking' && <p role="status" className="mt-6 text-center text-slate-600">{t('emailAuth.checking')}</p>}
      {state === 'ready' && <form onSubmit={submit} className="mt-6 space-y-4">
        <p className="text-sm text-slate-500">{t('emailAuth.resetHint')}</p><p className="text-xs text-slate-500">{t('emailAuth.passwordHint')}</p>
        <label className="block text-sm text-slate-700">{t('emailAuth.newPassword')}<input autoFocus required type="password" autoComplete="new-password" minLength={12} value={password} disabled={busy} onChange={e => setPassword(e.target.value)} className={`${authInputClass} mt-1.5`} /></label>
        <label className="block text-sm text-slate-700">{t('emailAuth.confirmPassword')}<input required type="password" autoComplete="new-password" minLength={12} value={confirm} disabled={busy} onChange={e => setConfirm(e.target.value)} className={`${authInputClass} mt-1.5`} /></label>
        {error && <p role="alert" className="text-sm text-red-700">{t(error)}</p>}
        <button disabled={busy} className={authSubmitClass}>{busy && <Loader2 size={18} className="animate-spin" />}{t('emailAuth.savePassword')}</button>
      </form>}
      {(state === 'expired' || state === 'success') && <div className="mt-6 space-y-5">
        <p role={state === 'expired' ? 'alert' : 'status'} className="text-sm text-slate-600">{t(`emailAuth.${state === 'expired' ? 'expired' : 'resetSuccess'}`)}</p>
        {state === 'expired' ? <EmailAuthForm initialMode="forgot" onBack={() => { window.location.assign('/login'); }} /> : <Link to="/login" className={authSubmitClass}>{t('emailAuth.back')}</Link>}
      </div>}
    </main>
  </div>;
}

import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { ArrowLeft, Trash2, LoaderCircle } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { supabase } from '@/lib/supabase';
import { deleteAccount, deletionRequest, type DeletionStatus } from '@/lib/accountDeletion';
import { authInputClass, authSubmitClass } from './EmailAuthForm';

export default function DeleteAccountPage() {
  const { currentUser, loading } = useAuth();
  const { t } = useTranslation();
  const [password, setPassword] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [state, setState] = useState<DeletionStatus | null>(null);
  const [verified, setVerified] = useState(false);
  const inFlight = useRef(false);
  const receiptKey = currentUser ? `boxbin-delete:${currentUser.id}` : '';
  const apple = currentUser?.rawUser.identities?.some(i => i.provider === 'apple');
  const social = apple ? 'apple' : currentUser?.rawUser.app_metadata.provider === 'google' ? 'google' : null;
  useEffect(() => {
    const expected = sessionStorage.getItem('boxbin-delete-reauth');
    if (currentUser && expected) {
      sessionStorage.removeItem('boxbin-delete-reauth');
      if (currentUser.id === expected) setVerified(true);
      else setError('ACCOUNT_IDENTITY_MISMATCH');
    }
  }, [currentUser?.id]);
  useEffect(() => {
    const receipt = new URLSearchParams(window.location.hash.slice(1)).get('receipt');
    if (!receipt) return;
    let alive = true;
    const check = () => deletionRequest({ operation: 'status', receipt }).then(s => { if (alive) { setState(s); setError(''); } })
      .catch(() => { if (alive) setError('ACCOUNT_STATUS_UNAVAILABLE'); });
    void check();
    const timer = window.setInterval(check, 10000);
    return () => { alive = false; clearInterval(timer); };
  }, []);
  async function reauthenticate() {
    if (!currentUser || !social) return;
    sessionStorage.setItem('boxbin-delete-reauth', currentUser.id);
    const { error } = await supabase.auth.signInWithOAuth({ provider: social,
      options: { redirectTo: `${window.location.origin}/delete-account`, ...(social === 'google' ? { queryParams: { prompt: 'select_account' } } : {}) } });
    if (error) setError('ACCOUNT_REAUTH_REQUIRED');
  }
  async function remove() {
    if (!currentUser || !confirmed || inFlight.current) return;
    inFlight.current = true; setBusy(true); setError('');
    const actor = currentUser.id;
    try {
      if (!social) {
        const { data, error } = await supabase.auth.signInWithPassword({ email: currentUser.email || '', password });
        setPassword('');
        if (error || data.user?.id !== actor) throw new Error('ACCOUNT_REAUTH_REQUIRED');
      }
      const { data: { session } } = await supabase.auth.getSession();
      if (session?.user.id !== actor) throw new Error('ACCOUNT_IDENTITY_MISMATCH');
      const receipt = localStorage.getItem(receiptKey) || crypto.randomUUID();
      localStorage.setItem(receiptKey, receipt);
      const result = await deleteAccount(receipt, apple ? session.provider_refresh_token || undefined : undefined);
      const finalReceipt = result.receipt || receipt;
      localStorage.setItem(receiptKey, finalReceipt);
      setState(result);
      for (const key of Object.keys(localStorage)) {
        if (!key.startsWith('boxbin-delete:') && [actor, currentUser.uid].some(id => key.endsWith(id) || key.includes(`:${id}:`) || key.includes(`_${id}_`))) localStorage.removeItem(key);
      }
      localStorage.removeItem('impersonatedUser');
      await supabase.auth.signOut({ scope: 'local' });
      // Keep the receipt across reloads without sending it as an HTTP query/referrer.
      window.location.replace(`/delete-account#receipt=${finalReceipt}`);
    } catch (e) { setError(e instanceof Error ? e.message : 'ACCOUNT_UNAVAILABLE'); }
    finally { setBusy(false); inFlight.current = false; }
  }
  const isStatus = state && state.status !== 'not_found';
  return <main className="min-h-dvh bg-[#fffaf0] p-5 sm:p-10 flex items-center justify-center">
    <section className="w-full max-w-lg rounded-3xl bg-white border border-[#eadfc9] p-6 sm:p-8 shadow-sm space-y-5">
      <Link to={isStatus ? '/login' : '/home'} className="inline-flex items-center gap-2 text-sm text-slate-600"><ArrowLeft size={16} />{t('accountDeletion.back')}</Link>
      <div className="w-12 h-12 rounded-2xl bg-red-50 flex items-center justify-center"><Trash2 className="text-red-600" /></div>
      <h1 className="text-2xl font-bold">{t(isStatus ? 'accountDeletion.accepted' : 'accountDeletion.title')}</h1>
      {isStatus ? <p role="status" className="text-slate-600">{t(`accountDeletion.${state.status}`)}</p> : <>
        <p className="text-sm leading-relaxed text-slate-600">{t('accountDeletion.explanation')}</p>
        <p className="text-sm leading-relaxed text-slate-600">{t('accountDeletion.retention')}</p>
        {loading ? <LoaderCircle className="animate-spin" /> : !currentUser ? <Link to="/login" className={authSubmitClass}>{t('accountDeletion.signIn')}</Link> : <>
          <p className="font-medium break-all">{currentUser.email}</p>
          {social ? <button type="button" onClick={reauthenticate} disabled={busy} className={authSubmitClass}>{t('accountDeletion.verify', { provider: social === 'apple' ? 'Apple' : 'Google' })}</button>
            : <label className="block text-sm">{t('emailAuth.password')}<input type="password" autoComplete="current-password" className={`${authInputClass} mt-2`} value={password} onChange={e => setPassword(e.target.value)} disabled={busy} /></label>}
          <label className="flex gap-3 items-start text-sm"><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} disabled={busy} className="mt-1" />{t('accountDeletion.confirm')}</label>
          <button type="button" onClick={remove} disabled={busy || !confirmed || (social ? !verified : !password)} className="w-full rounded-xl min-h-12 bg-red-600 text-white font-semibold px-4 py-3 disabled:opacity-50">{busy ? t('accountDeletion.working') : t('accountDeletion.title')}</button>
        </>}
      </>}
      {error && <p role="alert" className="text-sm text-red-700">{t(`accountDeletion.errors.${error}`, { defaultValue: t('accountDeletion.errors.ACCOUNT_UNAVAILABLE') })}</p>}
    </section>
  </main>;
}

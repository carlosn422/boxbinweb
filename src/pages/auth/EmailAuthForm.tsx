import { useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Eye, EyeOff, Loader2 } from 'lucide-react';
import { EMAIL_RECOVERY_ENABLED, emailAuthErrorKey, submitEmailAuth, type EmailAuthMode } from '@/lib/emailAuth';
import { LEGAL_LINKS } from '@/config/appLinks';

export const authInputClass = 'w-full min-w-0 h-12 rounded-xl border border-slate-200 bg-slate-50 px-3 text-base text-slate-900 outline-none focus:border-brand-400 focus:ring-2 focus:ring-brand-100 disabled:opacity-60';
export const authSubmitClass = 'w-full min-h-12 rounded-xl bg-brand-400 px-4 py-3 text-sm font-semibold text-slate-900 hover:bg-brand-500 disabled:opacity-60 flex items-center justify-center gap-2';

export default function EmailAuthForm({ onBack, initialMode = 'signIn' }: { onBack: () => void; initialMode?: EmailAuthMode }) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<EmailAuthMode>(initialMode);
  const [email, setEmail] = useState('');
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  function switchMode(next: EmailAuthMode) {
    setMode(next); setError(''); setNotice(''); setPassword(''); setShowPassword(false);
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setError(''); setNotice('');
    try {
      const result = await submitEmailAuth(mode, email, password, { fullName, phone });
      setPassword('');
      if (result !== 'signedIn') setNotice(`emailAuth.${result}`);
      // AuthContext and the existing route guard preserve pending checkout.
    } catch (e) { setError(emailAuthErrorKey(e)); }
    finally { inFlight.current = false; setBusy(false); }
  }
  if (mode === 'forgot' && !EMAIL_RECOVERY_ENABLED) return <div className="space-y-4 text-sm text-slate-600">
    <p role="status">{t('emailAuth.recoveryUnavailable')}</p>
    <a href={LEGAL_LINKS.support} target="_blank" rel="noopener noreferrer" className={authSubmitClass}>{t('appUi.support', { defaultValue: 'Support' })}</a>
    <button type="button" onClick={() => switchMode('signIn')} className="w-full min-h-11">{t('emailAuth.back')}</button>
  </div>;
  return <form onSubmit={submit} className="space-y-4">
    {mode !== 'signIn' && <p className="text-sm text-slate-500">{t(`emailAuth.${mode === 'forgot' ? 'forgotHint' : 'signUpHint'}`)}</p>}
    {mode === 'signUp' && <label className="block text-sm font-medium text-slate-700">
      {t('emailAuth.fullName')}
      <input type="text" autoComplete="name" required minLength={2} maxLength={120} value={fullName} onChange={e => setFullName(e.target.value)} disabled={busy} className={`${authInputClass} mt-1.5`} />
    </label>}
    <label className="block text-sm font-medium text-slate-700">
      {t('emailAuth.email')}
      <input autoFocus type="email" autoComplete="email" autoCapitalize="none" spellCheck={false} required maxLength={254} value={email} onChange={e => setEmail(e.target.value)} disabled={busy} className={`${authInputClass} mt-1.5`} />
    </label>
    {mode !== 'forgot' && <div>
      <label className="block text-sm font-medium text-slate-700" htmlFor="email-password">{t('emailAuth.password')}</label>
      <div className="relative mt-1.5">
        <input id="email-password" type={showPassword ? 'text' : 'password'} autoComplete={mode === 'signUp' ? 'new-password' : 'current-password'} required minLength={mode === 'signUp' ? 12 : undefined} value={password} onChange={e => setPassword(e.target.value)} disabled={busy} className={`${authInputClass} pr-12`} aria-describedby={mode === 'signUp' ? 'password-hint' : undefined} />
        <button type="button" onClick={() => setShowPassword(v => !v)} aria-label={t(`emailAuth.${showPassword ? 'hidePassword' : 'showPassword'}`)} aria-pressed={showPassword} className="absolute right-0 top-0 h-12 w-12 flex items-center justify-center text-slate-500">{showPassword ? <EyeOff size={18} /> : <Eye size={18} />}</button>
      </div>
      {mode === 'signUp' && <p id="password-hint" className="mt-2 text-xs text-slate-500">{t('emailAuth.passwordHint')}</p>}
    </div>}
    {mode === 'signUp' && <label className="block text-sm font-medium text-slate-700">
      {t('emailAuth.phone')}
      <input type="tel" autoComplete="tel" maxLength={30} value={phone} onChange={e => setPhone(e.target.value)} disabled={busy} className={`${authInputClass} mt-1.5`} />
    </label>}
    {error && <p role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-700">{t(error)}</p>}
    {notice && <p role="status" className="rounded-xl bg-emerald-50 p-3 text-sm text-emerald-800">{t(notice)}</p>}
    <button type="submit" disabled={busy} className={authSubmitClass}>{busy && <Loader2 size={18} className="animate-spin" />}{t(`emailAuth.${mode === 'forgot' ? 'sendReset' : mode}`)}</button>
    <div className="flex flex-col items-center gap-1 text-sm">
      {mode === 'signIn' ? <>
        <button type="button" disabled={busy} onClick={() => switchMode('forgot')} className="min-h-11 text-slate-600 underline underline-offset-4">{t('emailAuth.forgot')}</button>
        <button type="button" disabled={busy} onClick={() => switchMode('signUp')} className="min-h-11 font-medium text-slate-800">{t('emailAuth.createHint')}</button>
      </> : <button type="button" disabled={busy} onClick={() => switchMode('signIn')} className="min-h-11 text-slate-700">{t('emailAuth.back')}</button>}
      <button type="button" disabled={busy} onClick={onBack} className="min-h-11 text-slate-500">{t('emailAuth.otherMethods')}</button>
    </div>
  </form>;
}

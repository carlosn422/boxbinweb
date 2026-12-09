import { supabase, syncUserProfile, formatSupabaseUser } from './supabase';
const authWebUrl = () => window.location.origin;

export const EMAIL_RECOVERY_ENABLED = import.meta.env.VITE_EMAIL_RECOVERY_ENABLED === 'true';

export type EmailAuthMode = 'signIn' | 'signUp' | 'forgot';

export function isStrongPassword(password: string) {
  return password.length >= 12 && /[a-z]/.test(password) && /[A-Z]/.test(password)
    && /[0-9]/.test(password) && /[!@#$%^&*()_+\-=\[\]{};'\\:"|<>?,./`~]/.test(password);
}

export async function submitEmailAuth(mode: EmailAuthMode, email: string, password: string, profile?: { fullName: string; phone: string }) {
  const address = email.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) throw { code: 'invalid_email' };
  if (mode !== 'forgot' && !password) throw { code: 'invalid_credentials' };
  if (mode === 'signUp' && !isStrongPassword(password)) throw { code: 'weak_password' };
  const fullName = profile?.fullName.trim() || '';
  const phone = profile?.phone.trim() || '';
  if (mode === 'signUp') {
    if (fullName.length < 2 || fullName.length > 120) throw { code: 'invalid_name' };
    if (phone && (!/^\+?[0-9 ()-]+$/.test(phone) || phone.replace(/\D/g, '').length < 7 || phone.replace(/\D/g, '').length > 15)) throw { code: 'invalid_phone' };
  }
  if (mode === 'forgot') {
    if (!EMAIL_RECOVERY_ENABLED) throw { code: 'recovery_unavailable' };
    const { error } = await supabase.auth.resetPasswordForEmail(address, { redirectTo: `${authWebUrl()}/reset-password` });
    if (error) throw error;
    return 'recoverySent' as const;
  }
  const { data, error } = mode === 'signUp'
    ? await supabase.auth.signUp({ email: address, password, options: { emailRedirectTo: `${authWebUrl()}/login`, data: { full_name: fullName, displayName: fullName, ...(phone ? { contact_phone: phone } : {}) } } })
    : await supabase.auth.signInWithPassword({ email: address, password });
  if (error) throw error;
  if (!data.session) {
    if (mode === 'signUp') return 'confirmation' as const;
    throw { code: 'invalid_credentials' };
  }
  await syncUserProfile(formatSupabaseUser(data.user));
  return 'signedIn' as const;
}

export function emailAuthErrorKey(error: unknown) {
  const code = (error as { code?: string; status?: number })?.code;
  if (code === 'recovery_unavailable') return 'emailAuth.recoveryUnavailable';
  if (code === 'invalid_name') return 'emailAuth.invalidName';
  if (code === 'invalid_phone') return 'emailAuth.invalidPhone';
  if (code === 'user_already_exists' || code === 'email_exists') return 'emailAuth.alreadyRegistered';
  if (code === 'invalid_credentials') return 'emailAuth.invalidCredentials';
  if (code === 'email_not_confirmed') return 'emailAuth.notConfirmed';
  if (code === 'invalid_email' || code === 'email_address_invalid') return 'emailAuth.invalidEmail';
  if (code === 'weak_password') return 'emailAuth.weakPassword';
  if (code === 'same_password') return 'emailAuth.samePassword';
  if ((error as { status?: number })?.status === 429 || code?.startsWith('over_')) return 'emailAuth.rateLimited';
  return 'emailAuth.failed';
}

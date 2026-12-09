// Capture before Supabase consumes and clears the implicit recovery URL.
const params = new URLSearchParams(window.location.hash.slice(1));
const recoveryToken = window.location.pathname === '/reset-password'
  && params.get('type') === 'recovery' && params.get('refresh_token')
  ? params.get('access_token') : null;

export function matchesPasswordRecoverySession(accessToken?: string) {
  return Boolean(recoveryToken && accessToken === recoveryToken);
}

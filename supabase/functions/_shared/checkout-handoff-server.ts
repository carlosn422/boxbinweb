import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.109.0';

const headers = {
  'Access-Control-Allow-Origin': 'https://my.boxbin.app',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
};
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers });
export function checkoutPayload(value: any) {
  if (!value || !['tokens', 'subscription', 'manage', 'payment-method'].includes(value.kind)
    || typeof value.account !== 'string' || !/^[a-f0-9-]{36}$/i.test(value.account)
    || (value.priceId !== undefined && (typeof value.priceId !== 'string' || !/^price_[A-Za-z0-9]+$/.test(value.priceId)))
    || (['tokens', 'subscription'].includes(value.kind) && !value.priceId)) throw new Error('HANDOFF_INVALID');
  return { kind: value.kind, account: value.account, ...(value.priceId ? { priceId: value.priceId } : {}) };
}
export async function hashCode(code: string) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(code));
  return Array.from(new Uint8Array(hash), value => value.toString(16).padStart(2, '0')).join('');
}
function eligible(user: any) {
  // Do not use an email link to bypass an account's verified MFA factors.
  return user?.email && user.email_confirmed_at && !user.factors?.some((factor: any) => factor.status === 'verified');
}
export async function handoffHandler(req: Request) {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (req.method !== 'POST') return reply({ code: 'HANDOFF_INVALID' }, 405);
  try {
    const raw = await req.text();
    if (raw.length > 4096) return reply({ code: 'HANDOFF_INVALID' }, 413);
    const body = JSON.parse(raw);
    const checkout = checkoutPayload(body.checkout);
    const url = Deno.env.get('SUPABASE_URL'), key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (!url || !key) return reply({ code: 'HANDOFF_UNAVAILABLE' }, 503);
    const options = { auth: { persistSession: false, autoRefreshToken: false } };
    const db = createClient(url, key, options);
    if (body.operation === 'create') {
      const token = req.headers.get('Authorization')?.match(/^Bearer (\S+)$/i)?.[1];
      if (!token) return reply({ code: 'HANDOFF_UNAUTHORIZED' }, 401);
      const { data, error } = await db.auth.getUser(token);
      if (error || !data.user || data.user.id !== checkout.account) return reply({ code: 'HANDOFF_UNAUTHORIZED' }, 401);
      if (!eligible(data.user)) return reply({ code: 'HANDOFF_UNAVAILABLE' }, 409);
      const code = Array.from(crypto.getRandomValues(new Uint8Array(32)), value => value.toString(16).padStart(2, '0')).join('');
      const issued = await db.rpc('issue_checkout_handoff', { p_actor: data.user.id, p_hash: await hashCode(code), p_checkout: checkout });
      if (issued.error) return reply({ code: issued.error.message?.includes('HANDOFF_RATE_LIMIT') ? 'HANDOFF_RATE_LIMIT' : 'HANDOFF_UNAVAILABLE' }, issued.error.message?.includes('HANDOFF_RATE_LIMIT') ? 429 : 503);
      return reply({ code, expiresIn: 120 });
    }
    if (body.operation !== 'consume' || typeof body.code !== 'string' || !/^[a-f0-9]{64}$/.test(body.code)) return reply({ code: 'HANDOFF_INVALID' }, 400);
    // Atomic UPDATE consumes the code before any session can be minted.
    const consumed = await db.rpc('consume_checkout_handoff', { p_hash: await hashCode(body.code), p_checkout: checkout });
    if (consumed.error) return reply({ code: 'HANDOFF_UNAVAILABLE' }, 503);
    if (!consumed.data || consumed.data.actor !== checkout.account) return reply({ code: 'HANDOFF_EXPIRED' }, 401);
    const existing = await db.auth.admin.getUserById(consumed.data.actor);
    if (existing.error || !eligible(existing.data.user)) return reply({ code: 'HANDOFF_UNAVAILABLE' }, 409);
    const link = await db.auth.admin.generateLink({ type: 'magiclink', email: existing.data.user!.email! });
    if (link.error || link.data.user?.id !== consumed.data.actor || !link.data.properties?.hashed_token) return reply({ code: 'HANDOFF_UNAVAILABLE' }, 503);
    // Use a separate client: verifyOtp must never replace the service client's auth.
    const auth = createClient(url, Deno.env.get('SUPABASE_ANON_KEY') || key, options);
    const verified = await auth.auth.verifyOtp({ token_hash: link.data.properties.hashed_token, type: 'email' });
    const session = verified.data.session;
    if (verified.error || !session || session.user.id !== consumed.data.actor) return reply({ code: 'HANDOFF_UNAVAILABLE' }, 503);
    return reply({ checkout: consumed.data.checkout, session: { access_token: session.access_token, refresh_token: session.refresh_token, userId: session.user.id } });
  } catch { return reply({ code: 'HANDOFF_INVALID' }, 400); }
}

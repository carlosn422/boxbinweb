import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.109.0';
import { createVerify } from 'node:crypto';
import { ebayConfig, sha256, exchangeToken, ebayRequest } from './ebay-core.ts';

const keys = new Map<string, { key: string; digest: string; expires: number }>();
export function verifyNotification(payload: string, signature: string, key: string, digest = 'SHA256') {
  if (!['SHA256', 'SHA1'].includes(digest)) return false;
  const raw = createVerify(digest);
  raw.update(payload);
  if (raw.verify(key, signature, 'base64')) return true;
  // Also support the canonical JSON serialization used by eBay's official SDK.
  const canonical = createVerify(digest);
  canonical.update(JSON.stringify(JSON.parse(payload)));
  return canonical.verify(key, signature, 'base64');
}
export async function ebayNotifications(req: Request) {
  const cfg = ebayConfig(k => Deno.env.get(k));
  const verification = Deno.env.get('EBAY_DELETION_VERIFY_TOKEN');
  const endpoint = `${Deno.env.get('SUPABASE_URL')}/functions/v1/boxbin-ebay-notifications`;
  if (!verification) return new Response(null, { status: 503 });
  if (req.method === 'GET') {
    const challenge = new URL(req.url).searchParams.get('challenge_code');
    if (!challenge || challenge.length > 512) return new Response(null, { status: 400 });
    return new Response(JSON.stringify({ challengeResponse: await sha256(challenge + verification + endpoint) }), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
  }
  if (req.method !== 'POST') return new Response(null, { status: 405 });
  let raw: string, body: any, signature: any;
  try {
    raw = await req.text();
    if (raw.length > 65536) return new Response(null, { status: 413 });
    const header = req.headers.get('x-ebay-signature') || '';
    if (header.length > 4096) throw new Error();
    signature = JSON.parse(atob(header));
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(signature.kid) || signature.alg?.toLowerCase() !== 'ecdsa' || !['SHA1', 'SHA256'].includes(signature.digest?.toUpperCase()) || typeof signature.signature !== 'string') throw new Error();
    body = JSON.parse(raw);
  } catch { return new Response(null, { status: 412 }); }
  try {
    const cacheId = `${cfg.environment}:${signature.kid}`;
    let entry = keys.get(cacheId);
    if (!entry || entry.expires < Date.now()) {
      const token = await exchangeToken(cfg, { grant_type: 'client_credentials', scope: 'https://api.ebay.com/oauth/api_scope' });
      const data = await ebayRequest(cfg, token.access_token, `/commerce/notification/v1/public_key/${encodeURIComponent(signature.kid)}`);
      if (typeof data.key !== 'string' || !['SHA1', 'SHA256'].includes(data.digest?.toUpperCase())) throw new Error();
      entry = { digest: data.digest.toUpperCase(), key: data.key.replace('-----BEGIN PUBLIC KEY-----', '-----BEGIN PUBLIC KEY-----\n').replace('-----END PUBLIC KEY-----', '\n-----END PUBLIC KEY-----'), expires: Date.now() + 3600000 };
      if (keys.size >= 32) keys.delete(keys.keys().next().value!);
      keys.set(cacheId, entry);
    }
    if (!verifyNotification(raw, signature.signature, entry.key, entry.digest)) return new Response(null, { status: 412 });
    if (body.metadata?.topic !== 'MARKETPLACE_ACCOUNT_DELETION' || typeof body.notification?.data?.userId !== 'string') return new Response(null, { status: 400 });
    const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
    const { error } = await db.rpc('ebay_delete_account', { p_user: body.notification.data.userId, p_environment: cfg.environment });
    if (error) return new Response(null, { status: 503 });
    return new Response(null, { status: 204 });
  } catch { return new Response(null, { status: 503 }); }
}

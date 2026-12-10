import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.109.0';

const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };
const reply = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers });
const uuid = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const bytes = new TextEncoder();
const base64 = (value: Uint8Array) => btoa(String.fromCharCode(...value));
const unbase64 = (value: string) => Uint8Array.from(atob(value), c => c.charCodeAt(0));
const url64 = (value: Uint8Array) => base64(value).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
const decodeJwt = (value: string) => JSON.parse(atob(value.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
class DeletionError extends Error {
  constructor(public code: string, public status = 503) { super(code); }
}
function required(name: string) {
  const value = Deno.env.get(name);
  if (!value) throw new DeletionError('ACCOUNT_CONFIGURATION');
  return value;
}
function client() {
  return createClient(required('SUPABASE_URL'), required('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false, autoRefreshToken: false } });
}
async function rpc(db: any, name: string, args: Record<string, unknown>) {
  const { data, error } = await db.rpc(name, args);
  if (error) {
    const known = ['ACCOUNT_CHECKOUT_BUSY', 'ACCOUNT_SHARED_IDENTITY', 'ACCOUNT_APPLE_REQUIRED'];
    const code = known.find(c => error.message?.includes(c));
    const sqlFailure = /^(P0001|23...|40...|42...|55...)$/.test(error.code || '');
    throw new DeletionError(code || (sqlFailure ? 'ACCOUNT_TRANSACTION_FAILED' : 'ACCOUNT_UNAVAILABLE'), code ? 409 : 503);
  }
  return data;
}

export async function appleClientSecret(clientId: string) {
  const pem = required('APPLE_SIGN_IN_PRIVATE_KEY').replace(/\\n/g, '\n').replace(/-----[^-]+-----|\s/g, '');
  const key = await crypto.subtle.importKey('pkcs8', unbase64(pem), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const now = Math.floor(Date.now() / 1000);
  const input = url64(bytes.encode(JSON.stringify({ alg: 'ES256', kid: required('APPLE_SIGN_IN_KEY_ID') }))) + '.'
    + url64(bytes.encode(JSON.stringify({ iss: required('APPLE_SIGN_IN_TEAM_ID'), iat: now, exp: now + 300, aud: 'https://appleid.apple.com', sub: clientId })));
  return input + '.' + url64(new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, bytes.encode(input))));
}
async function appleRequest(path: 'token' | 'revoke', params: Record<string, string>) {
  const response = await fetch(`https://appleid.apple.com/auth/${path}`, { method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params), signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new DeletionError(path === 'token' ? 'ACCOUNT_APPLE_REAUTH' : 'ACCOUNT_APPLE_REVOKE', path === 'token' ? 409 : 503);
  return path === 'token' ? await response.json() : null;
}
async function cipherKey() {
  return crypto.subtle.importKey('raw', unbase64(required('ACCOUNT_DELETION_ENCRYPTION_KEY')), 'AES-GCM', false, ['encrypt', 'decrypt']);
}
export async function sealApple(value: object, actor: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: bytes.encode(actor) }, await cipherKey(), bytes.encode(JSON.stringify(value)));
  return { actor, iv: base64(iv), ciphertext: base64(new Uint8Array(ciphertext)) };
}
async function openApple(value: any) {
  const clear = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unbase64(value.iv), additionalData: bytes.encode(value.actor) }, await cipherKey(), unbase64(value.ciphertext));
  return JSON.parse(new TextDecoder().decode(clear));
}
export async function prepareApple(user: any, input: any) {
  const identity = user.identities?.find((i: any) => i.provider === 'apple');
  if (!identity) return null;
  const native = input?.platform === 'ios';
  const clientId = required(native ? 'APPLE_SIGN_IN_IOS_CLIENT_ID' : 'APPLE_SIGN_IN_WEB_CLIENT_ID');
  const code = input?.code, refresh = input?.refreshToken;
  if (native ? typeof code !== 'string' || !code : typeof refresh !== 'string' || !refresh) throw new DeletionError('ACCOUNT_APPLE_REQUIRED', 409);
  // Exchange before deletion, revoke AFTER commit. The Apple server's response
  // must identify the same linked Apple user, never another signed-in account.
  const token = await appleRequest('token', { client_id: clientId, client_secret: await appleClientSecret(clientId),
    ...(native ? { code, grant_type: 'authorization_code' } : { refresh_token: refresh, grant_type: 'refresh_token' }) });
  const claims = decodeJwt(token.id_token);
  const subject = identity.identity_data?.sub || identity.id;
  if (claims.sub !== subject || claims.aud !== clientId || claims.iss !== 'https://appleid.apple.com') throw new DeletionError('ACCOUNT_IDENTITY_MISMATCH', 403);
  if (!token.refresh_token && !refresh) throw new DeletionError('ACCOUNT_APPLE_REAUTH', 409);
  return sealApple({ clientId, token: token.refresh_token || refresh }, user.id);
}

async function stripe(path: string, method: 'GET' | 'DELETE') {
  const secret = Deno.env.get('STRIPE_SECRET_KEY') || Deno.env.get('APIKEY');
  if (!secret) throw new DeletionError('ACCOUNT_STRIPE_CONFIGURATION');
  const response = await fetch(`https://api.stripe.com/v1/${path}`, { method,
    headers: { Authorization: `Bearer ${secret}`, 'Stripe-Version': '2023-10-16' }, signal: AbortSignal.timeout(15000) });
  const data = await response.json();
  // Only an explicit missing resource is idempotent success, not a wrong key or 403.
  if (response.status === 404 && data.error?.code === 'resource_missing') return { deleted: true };
  if (!response.ok) throw new DeletionError('ACCOUNT_STRIPE_RETRY');
  return data;
}
export async function executeDeletionTask(db: any, task: any) {
  if (task.kind === 'apple') {
    const data = await openApple(task.payload);
    await appleRequest('revoke', { client_id: data.clientId, client_secret: await appleClientSecret(data.clientId), token: data.token, token_type_hint: 'refresh_token' });
  } else if (task.kind === 'stripe') {
    const { customer, subscription } = task.payload;
    if (customer && /^cus_[A-Za-z0-9]+$/.test(customer)) {
      // Stripe deletes saved payment methods and cancels active subscriptions
      // when deleting a customer. Transaction records remain with the processor.
      await stripe(`customers/${customer}`, 'DELETE');
    } else if (subscription && /^sub_[A-Za-z0-9]+$/.test(subscription)) {
      const current = await stripe(`subscriptions/${subscription}`, 'GET');
      if (!current.deleted && current.status !== 'canceled') await stripe(`subscriptions/${subscription}`, 'DELETE');
    } else throw new DeletionError('ACCOUNT_TASK_INVALID');
  } else if (task.kind === 'storage') {
    const { bucket, name } = task.payload;
    if (typeof bucket !== 'string' || typeof name !== 'string' || !name) throw new DeletionError('ACCOUNT_TASK_INVALID');
    // Never DELETE storage.objects through SQL: only this API removes the bytes.
    const { error } = await db.storage.from(bucket).remove([name]);
    if (error) throw new DeletionError('ACCOUNT_STORAGE_RETRY');
  } else throw new DeletionError('ACCOUNT_TASK_INVALID');
}
export async function processDeletionTasks(db: any, budgetMs = 20000) {
  const started = Date.now(); let processed = 0;
  while (Date.now() - started < budgetMs && processed < 100) {
    const lease = crypto.randomUUID();
    const task = await rpc(db, 'account_deletion_claim', { p_lease: lease });
    if (!task) break;
    let error: string | null = null;
    try { await executeDeletionTask(db, task); }
    catch (e) { error = e instanceof DeletionError ? e.code : 'ACCOUNT_PROVIDER_RETRY'; }
    await rpc(db, 'account_deletion_finish', { p_task: task.id, p_lease: lease, p_error: error });
    processed++;
  }
  return processed;
}
async function status(db: any, id: string) {
  const { data, error } = await db.from('account_deletions').select('completed_at').eq('id', id).maybeSingle();
  if (error) throw new DeletionError('ACCOUNT_STATUS_UNAVAILABLE');
  return data ? { receipt: id, status: data.completed_at ? 'completed' : 'cleanup_pending' } : { status: 'not_found' };
}
export async function accountDeletionHandler(req: Request) {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (req.method !== 'POST') return reply({ code: 'METHOD_NOT_ALLOWED' }, 405);
  try {
    const raw = await req.text();
    if (raw.length > 16000) return reply({ code: 'ACCOUNT_INVALID' }, 413);
    const body = JSON.parse(raw), db = client();
    if (body.operation === 'work') {
      if (req.headers.get('Authorization') !== `Bearer ${required('ACCOUNT_DELETION_WORKER_SECRET')}`) return reply({ code: 'ACCOUNT_UNAUTHORIZED' }, 401);
      return reply({ processed: await processDeletionTasks(db) });
    }
    if (!uuid(body.receipt)) return reply({ code: 'ACCOUNT_INVALID' }, 400);
    // Unguessable receipt lets a user check completion after their Auth is gone.
    // It reveals only pending/completed, never identifiers, files or provider tokens.
    if (body.operation === 'status') return reply(await status(db, body.receipt));
    if (body.operation !== 'delete' || body.confirm !== 'DELETE') return reply({ code: 'ACCOUNT_INVALID' }, 400);
    const token = req.headers.get('Authorization')?.match(/^Bearer (\S+)$/i)?.[1];
    if (!token) return reply({ code: 'ACCOUNT_UNAUTHORIZED' }, 401);
    const { data, error } = await db.auth.getUser(token);
    if (error || !data.user) return reply({ code: 'ACCOUNT_UNAUTHORIZED' }, 401);
    // getUser verified the signature. Refreshing a session must not count as reauth.
    const claims = decodeJwt(token);
    const recent = claims.amr?.some((a: any) => ['password', 'oauth', 'otp'].includes(a.method)
      && typeof a.timestamp === 'number' && a.timestamp > Date.now() / 1000 - 600 && a.timestamp < Date.now() / 1000 + 30);
    if (!recent) return reply({ code: 'ACCOUNT_REAUTH_REQUIRED' }, 409);
    required('ACCOUNT_DELETION_WORKER_SECRET');
    const apple = await prepareApple(data.user, body.apple);
    const receipt = await rpc(db, 'account_delete', { p_actor: data.user.id, p_request: body.receipt, p_apple: apple });
    // A committed deletion must never be reported as failed because cleanup failed.
    // Cron owns retries; do not depend on a detached Promise / Edge lifetime.
    return reply(await status(db, receipt), 202);
  } catch (error) {
    if (error instanceof DeletionError) return reply({ code: error.code }, error.status);
    return reply({ code: 'ACCOUNT_UNAVAILABLE' }, 503);
  }
}

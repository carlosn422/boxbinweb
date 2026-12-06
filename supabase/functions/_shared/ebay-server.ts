import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.109.0';
import { ebayConfig, EbayError, authorizationUrl, returnUrl, randomCode, sha256, encryptTokens, decryptTokens, exchangeToken, ebayRequest, validateDraft, conditionNames, orderLines, escapeHtml } from './ebay-core.ts';

const config = () => ebayConfig(key => Deno.env.get(key));
const dbClient = () => createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false, autoRefreshToken: false } });
export function checked(result: any): any {
  if (result.error) {
    const code = result.error.message?.match(/(?:EBAY|SALES)_[A-Z_]+/)?.[0];
    throw new EbayError(code || 'EBAY_UNAVAILABLE', code ? 409 : 503);
  }
  return result.data;
}
function headers(req: Request) {
  const origin = req.headers.get('Origin'), allowed = config().webOrigin;
  return { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'Access-Control-Allow-Origin': origin === allowed ? origin : allowed, 'Access-Control-Allow-Headers': 'authorization,apikey,x-client-info,content-type', 'Access-Control-Allow-Methods': 'POST,OPTIONS', Vary: 'Origin' };
}
const json = (req: Request, body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: headers(req) });
function errorResponse(req: Request, error: unknown) {
  const e = error instanceof EbayError ? error : new EbayError('EBAY_UNAVAILABLE', 503);
  return json(req, { code: e.code, ...(e.detail ? { detail: e.detail } : {}) }, e.status);
}
async function authenticate(req: Request, db: any) {
  const bearer = req.headers.get('Authorization')?.match(/^Bearer (\S+)$/i)?.[1];
  if (!bearer) throw new EbayError('EBAY_UNAUTHORIZED', 401);
  const { data, error } = await db.auth.getUser(bearer);
  if (error || !data.user) throw new EbayError('EBAY_UNAUTHORIZED', 401);
  const owner = checked(await db.rpc('copilot_owner', { p_actor: data.user.id }));
  if (!owner) throw new EbayError('EBAY_UNAUTHORIZED', 401);
  return { actor: data.user.id, owner };
}
async function connection(db: any, owner: string) {
  return checked(await db.from('ebay_connections').select('*').eq('owner_id', owner).eq('environment', config().environment).maybeSingle());
}
async function withLease<T>(db: any, c: any, work: (token: string) => Promise<T>) {
  const lease = crypto.randomUUID();
  if (!checked(await db.rpc('ebay_take_lease', { p_connection: c.id, p_lease: lease }))) throw new EbayError('EBAY_BUSY', 409);
  try {
    if (!c.token_cipher) throw new EbayError('EBAY_RECONNECT', 409);
    const cfg = config();
    const stored = await decryptTokens(c.token_cipher, cfg.encryptionKey, c.id);
    let token = stored.access_token;
    if (!token || stored.expires_at < Date.now() + 60000) {
      const refreshed = await exchangeToken(cfg, { grant_type: 'refresh_token', refresh_token: stored.refresh_token });
      const cipher = await encryptTokens({ ...stored, access_token: refreshed.access_token, expires_at: Date.now() + refreshed.expires_in * 1000 }, cfg.encryptionKey, c.id);
      checked(await db.from('ebay_connections').update({ token_cipher: cipher }).eq('id', c.id).eq('lease_id', lease).select('id').single());
      token = refreshed.access_token;
    }
    return await work(token);
  } finally { checked(await db.rpc('ebay_release_lease', { p_connection: c.id, p_lease: lease })); }
}
async function getOffers(token: string, sku: string) {
  try { return (await ebayRequest(config(), token, `/sell/inventory/v1/offer?sku=${encodeURIComponent(sku)}&marketplace_id=EBAY_US`)).offers || []; }
  catch (e) {
    // The API's no-offers response is 404. Do not treat all provider failures as empty.
    if (e instanceof EbayError && e.providerStatus === 404) return [];
    throw e;
  }
}
async function publicationOptions(token: string) {
  const cfg = config();
  const [payment, returns, shipping, locations] = await Promise.all([
    ebayRequest(cfg, token, '/sell/account/v1/payment_policy?marketplace_id=EBAY_US'),
    ebayRequest(cfg, token, '/sell/account/v1/return_policy?marketplace_id=EBAY_US'),
    ebayRequest(cfg, token, '/sell/account/v1/fulfillment_policy?marketplace_id=EBAY_US'),
    ebayRequest(cfg, token, '/sell/inventory/v1/location?limit=100'),
  ]);
  return { payment: (payment.paymentPolicies || []).map((p: any) => ({ id: p.paymentPolicyId, name: p.name })), returns: (returns.returnPolicies || []).map((p: any) => ({ id: p.returnPolicyId, name: p.name })), shipping: (shipping.fulfillmentPolicies || []).map((p: any) => ({ id: p.fulfillmentPolicyId, name: p.name })), locations: (locations.locations || []).filter((p: any) => p.merchantLocationStatus === 'ENABLED').map((p: any) => ({ id: p.merchantLocationKey, name: p.name || p.location?.address?.postalCode || p.merchantLocationKey })) };
}
async function categoryDetails(token: string, id: string) {
  if (!/^\d+$/.test(id)) throw new EbayError('EBAY_INVALID');
  const cfg = config();
  const tree = await ebayRequest(cfg, token, '/commerce/taxonomy/v1/get_default_category_tree_id?marketplace_id=EBAY_US');
  const [aspects, conditions] = await Promise.all([
    ebayRequest(cfg, token, `/commerce/taxonomy/v1/category_tree/${encodeURIComponent(tree.categoryTreeId)}/get_item_aspects_for_category?category_id=${id}`),
    ebayRequest(cfg, token, `/sell/metadata/v1/marketplace/EBAY_US/get_item_condition_policies?filter=${encodeURIComponent(`categoryIds:{${id}}`)}`),
  ]);
  return { aspects: (aspects.aspects || []).map((a: any) => ({ name: a.localizedAspectName, required: !!a.aspectConstraint?.aspectRequired, selectionOnly: a.aspectConstraint?.aspectMode === 'SELECTION_ONLY', values: (a.aspectValues || []).map((v: any) => v.localizedValue) })), conditions: (conditions.itemConditionPolicies?.[0]?.itemConditions || []).filter((c: any) => conditionNames[c.conditionId]).map((c: any) => ({ id: conditionNames[c.conditionId], name: c.conditionDescription })) };
}
async function publish(db: any, c: any, token: string, body: any) {
  const input = validateDraft(body.draft);
  const item = checked(await db.from('items').select('id,userId,quantity,cuantity').eq('id', String(body.itemId)).eq('userId', c.owner_id).single());
  if (!item) throw new EbayError('EBAY_ITEM_UNAVAILABLE');
  const listing = checked(await db.rpc('ebay_reserve_listing', { p_connection: c.id, p_item: item.id, p_quantity: input.quantity, p_draft: input }));
  if (listing.state === 'active') return { listingId: listing.listing_id };
  const draft = validateDraft(listing.draft); // frozen across ambiguous retries
  const cfg = config(), offers = await getOffers(token, listing.sku);
  let offer = offers.find((o: any) => o.marketplaceId === 'EBAY_US' && o.format === 'FIXED_PRICE');
  if (offer?.status === 'PUBLISHED' && offer.listing?.listingId) {
    checked(await db.rpc('ebay_finish_listing', { p_listing: listing.id, p_offer: offer.offerId, p_external: offer.listing.listingId }));
    return { listingId: offer.listing.listingId };
  }
  const details = await categoryDetails(token, draft.categoryId);
  if (!details.conditions.some((c: any) => c.id === draft.condition)) throw new EbayError('EBAY_INVALID_DRAFT');
  for (const aspect of details.aspects) {
    const values = draft.aspects[aspect.name] || [];
    if ((aspect.required && !values.length) || (aspect.selectionOnly && values.some(v => !aspect.values.includes(v)))) throw new EbayError('EBAY_ASPECTS_REQUIRED');
  }
  await ebayRequest(cfg, token, `/sell/inventory/v1/inventory_item/${encodeURIComponent(listing.sku)}`, 'PUT', {
    availability: { shipToLocationAvailability: { quantity: draft.quantity } }, condition: draft.condition, ...(draft.conditionDescription ? { conditionDescription: draft.conditionDescription } : {}),
    product: { title: draft.title, description: draft.description, aspects: draft.aspects, imageUrls: draft.imageUrls },
  });
  const payload = { sku: listing.sku, marketplaceId: 'EBAY_US', format: 'FIXED_PRICE', availableQuantity: draft.quantity, categoryId: draft.categoryId, listingDescription: escapeHtml(draft.description).replace(/\n/g, '<br>'), listingDuration: 'GTC', merchantLocationKey: draft.location, pricingSummary: { price: { value: draft.price, currency: 'USD' } }, listingPolicies: { paymentPolicyId: draft.paymentPolicyId, returnPolicyId: draft.returnPolicyId, fulfillmentPolicyId: draft.fulfillmentPolicyId } };
  if (offer) await ebayRequest(cfg, token, `/sell/inventory/v1/offer/${encodeURIComponent(offer.offerId)}`, 'PUT', payload);
  else offer = await ebayRequest(cfg, token, '/sell/inventory/v1/offer', 'POST', payload);
  checked(await db.from('ebay_listings').update({ offer_id: offer.offerId }).eq('id', listing.id));
  const published = await ebayRequest(cfg, token, `/sell/inventory/v1/offer/${encodeURIComponent(offer.offerId)}/publish`, 'POST');
  checked(await db.rpc('ebay_finish_listing', { p_listing: listing.id, p_offer: offer.offerId, p_external: published.listingId }));
  return { listingId: published.listingId };
}
export async function syncOrders(db: any, c: any, token: string) {
  const cfg = config(), until = new Date().toISOString();
  const since = new Date(Math.max(Date.parse(c.connected_at), Date.parse(c.last_sync_at || c.connected_at) - 120000)).toISOString();
  let processed = 0; const started = Date.now();
  try {
    for (let offset = 0; offset < 1000; offset += 100) {
      const filter = encodeURIComponent(`lastmodifieddate:[${since}..${until}]`);
      const page = await ebayRequest(cfg, token, `/sell/fulfillment/v1/order?filter=${filter}&limit=100&offset=${offset}`);
      for (const order of page.orders || []) {
        // Ignore pre-connection orders even if later modified; never import an
        // unrelated seller's historical inventory movements.
        if (Date.parse(order.creationDate) < Date.parse(c.connected_at)) continue;
        for (const line of orderLines(order)) {
          if (Date.now() - started > 90000) throw new EbayError('EBAY_SYNC_LIMIT', 409);
          const result = checked(await db.rpc('ebay_apply_order_line', { p_connection: c.id, ...line }));
          if (result === 'recorded') processed++;
        }
      }
      if (!page.next) {
        checked(await db.from('ebay_connections').update({ last_sync_at: until, sync_error: null }).eq('id', c.id));
        return { processed };
      }
    }
    throw new EbayError('EBAY_SYNC_LIMIT', 409);
  } catch (error) {
    checked(await db.from('ebay_connections').update({ sync_error: error instanceof EbayError ? error.code : 'EBAY_UNAVAILABLE' }).eq('id', c.id));
    throw error; // Cursor is not advanced; next run replays safely.
  }
}
export async function ebayHandler(req: Request) {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: headers(req) });
  if (req.method !== 'POST') return json(req, { code: 'EBAY_INVALID' }, 405);
  try {
    const raw = await req.text(); if (raw.length > 50000) throw new EbayError('EBAY_INVALID', 413);
    const body = JSON.parse(raw), db = dbClient(), user = await authenticate(req, db), cfg = config();
    // Never accept a client-provided owner. Read-only shared inventories cannot connect accounts.
    if (body.owner && body.owner !== user.owner) throw new EbayError('EBAY_FORBIDDEN', 403);
    if (body.action === 'status' && !cfg.ready) return json(req, { configured: false, environment: cfg.environment, connected: false, listings: [] });
    if (!cfg.ready) throw new EbayError('EBAY_NOT_CONFIGURED', 503);
    const c = await connection(db, user.owner);
    if (body.action === 'status') {
      const listings = c ? checked(await db.from('ebay_listings').select('id,item_id,state,listing_id').eq('connection_id', c.id).order('created_at', { ascending: false })) : [];
      return json(req, { configured: true, environment: cfg.environment, connected: !!c?.token_cipher, username: c?.username, lastSync: c?.last_sync_at, syncError: c?.sync_error, listings });
    }
    if (body.action === 'connect') {
      checked(await db.from('ebay_oauth_states').delete().eq('actor', user.actor));
      const state = randomCode();
      checked(await db.from('ebay_oauth_states').insert({ state_hash: await sha256(state), actor: user.actor, owner_id: user.owner, environment: cfg.environment, destination: body.destination === 'app' ? 'app' : 'web' }));
      return json(req, { url: authorizationUrl(cfg, state) });
    }
    if (!c?.token_cipher) throw new EbayError('EBAY_RECONNECT', 409);
    const result = await withLease(db, c, async token => {
      if (body.action === 'options') return publicationOptions(token);
      if (body.action === 'categories') {
        const q = String(body.query || '').trim(); if (q.length < 2 || q.length > 80) throw new EbayError('EBAY_INVALID');
        const tree = await ebayRequest(cfg, token, '/commerce/taxonomy/v1/get_default_category_tree_id?marketplace_id=EBAY_US');
        const data = await ebayRequest(cfg, token, `/commerce/taxonomy/v1/category_tree/${encodeURIComponent(tree.categoryTreeId)}/get_category_suggestions?q=${encodeURIComponent(q)}`);
        return { categories: (data.categorySuggestions || []).map((v: any) => ({ id: v.category.categoryId, name: [...(v.categoryTreeNodeAncestors || []).map((a: any) => a.categoryName), v.category.categoryName].join(' / ') })).slice(0, 20) };
      }
      if (body.action === 'category') return categoryDetails(token, String(body.categoryId));
      if (body.action === 'location') {
        if (!/^\d{5}(?:-\d{4})?$/.test(body.postalCode || '')) throw new EbayError('EBAY_LOCATION_REQUIRED');
        const key = `boxbin-${c.id.slice(0, 8)}-${body.postalCode}`;
        const known = await publicationOptions(token);
        if (!known.locations.some((l: any) => l.id === key)) await ebayRequest(cfg, token, `/sell/inventory/v1/location/${key}`, 'POST', { name: `BoxBin ${body.postalCode}`, location: { address: { postalCode: body.postalCode, country: 'US' } }, merchantLocationStatus: 'ENABLED', locationTypes: ['WAREHOUSE'] });
        return publicationOptions(token);
      }
      if (body.action === 'resume') {
        if (body.confirm !== true) throw new EbayError('EBAY_CONFIRM_REQUIRED');
        const l = checked(await db.from('ebay_listings').select('*').eq('connection_id', c.id).eq('id', body.listingId).single());
        return publish(db, c, token, { itemId: l.item_id, draft: l.draft });
      }
      if (body.action === 'resetDraft') {
        const l = checked(await db.from('ebay_listings').select('*').eq('connection_id', c.id).eq('id', body.listingId).single());
        const offers = await getOffers(token, l.sku);
        if (offers.some((o: any) => o.status === 'PUBLISHED')) throw new EbayError('EBAY_ACTIVE_LISTINGS', 409);
        for (const o of offers) await ebayRequest(cfg, token, `/sell/inventory/v1/offer/${encodeURIComponent(o.offerId)}`, 'DELETE');
        checked(await db.from('ebay_listings').update({ state: 'draft', offer_id: null }).eq('id', l.id));
        return { ok: true };
      }
      if (body.action === 'publish') { if (body.confirm !== true) throw new EbayError('EBAY_CONFIRM_REQUIRED'); return publish(db, c, token, body); }
      if (body.action === 'sync') return syncOrders(db, c, token);
      if (body.action === 'withdraw') {
        const l = checked(await db.from('ebay_listings').select('*').eq('connection_id', c.id).eq('id', body.listingId).single());
        const offers = await getOffers(token, l.sku);
        for (const offer of offers) if (offer.status === 'PUBLISHED') await ebayRequest(cfg, token, `/sell/inventory/v1/offer/${encodeURIComponent(offer.offerId)}/withdraw`, 'POST');
        await syncOrders(db, c, token);
        checked(await db.from('ebay_listings').update({ state: 'withdrawn' }).eq('id', l.id));
        return { ok: true };
      }
      if (body.action === 'disconnect') {
        const active = checked(await db.from('ebay_listings').select('id').eq('connection_id', c.id).in('state', ['active','publishing']).limit(1));
        if (active.length) throw new EbayError('EBAY_ACTIVE_LISTINGS', 409);
        await syncOrders(db, c, token);
        checked(await db.from('ebay_connections').update({ token_cipher: null }).eq('id', c.id));
        checked(await db.from('ebay_oauth_states').delete().eq('owner_id', user.owner));
        return { ok: true };
      }
      throw new EbayError('EBAY_INVALID');
    });
    return json(req, result);
  } catch (error) { return errorResponse(req, error); }
}

export async function ebayCallback(req: Request) {
  const cfg = config();
  if (req.method !== 'GET') return new Response(null, { status: 405 });
  let destination = 'web', result = 'failed';
  try {
    if (!cfg.ready) throw new EbayError('EBAY_NOT_CONFIGURED');
    const url = new URL(req.url), state = url.searchParams.get('state') || '';
    if (!/^[a-f0-9]{64}$/.test(state)) throw new EbayError('EBAY_INVALID');
    const db = dbClient();
    const pending = checked(await db.from('ebay_oauth_states').delete().eq('state_hash', await sha256(state)).eq('environment', cfg.environment).gt('expires_at', new Date().toISOString()).select('*').maybeSingle());
    if (!pending) throw new EbayError('EBAY_EXPIRED');
    destination = pending.destination;
    if (url.searchParams.has('error')) result = 'canceled';
    else {
      const code = url.searchParams.get('code'); if (!code || code.length > 4096) throw new EbayError('EBAY_INVALID');
      // Recheck the actor and trusted inventory mapping after consent.
      const actor = await db.auth.admin.getUserById(pending.actor);
      if (actor.error || !actor.data.user || checked(await db.rpc('copilot_owner', { p_actor: pending.actor })) !== pending.owner_id) throw new EbayError('EBAY_FORBIDDEN');
      const tokens = await exchangeToken(cfg, { grant_type: 'authorization_code', code, redirect_uri: cfg.redirectName });
      const identity = await ebayRequest(cfg, tokens.access_token, '/commerce/identity/v1/user/');
      if (!identity.userId || !tokens.refresh_token) throw new EbayError('EBAY_UNAVAILABLE');
      const old = await connection(db, pending.owner_id), id = old?.id || crypto.randomUUID();
      if (old && old.ebay_user_id !== identity.userId) throw new EbayError('EBAY_DIFFERENT_ACCOUNT');
      // Never overwrite a token while a publication/sync worker owns the lease.
      if (old?.lease_until && Date.parse(old.lease_until) > Date.now()) throw new EbayError('EBAY_BUSY');
      const cipher = await encryptTokens({ access_token: tokens.access_token, refresh_token: tokens.refresh_token, expires_at: Date.now() + tokens.expires_in * 1000 }, cfg.encryptionKey, id);
      checked(await db.rpc('ebay_store_connection', { p_id: id, p_actor: pending.actor, p_owner: pending.owner_id, p_environment: cfg.environment, p_user: identity.userId, p_name: identity.username || null, p_cipher: cipher }));
      result = 'connected';
    }
  } catch { /* Never reflect codes, tokens or provider details in a redirect. */ }
  return new Response(null, { status: 303, headers: { Location: returnUrl(cfg, destination, result), 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } });
}
export async function ebaySyncJob(req: Request) {
  if (req.method !== 'POST') return new Response(null, { status: 405 });
  const secret = Deno.env.get('EBAY_SYNC_SECRET');
  if (!secret || await sha256(req.headers.get('Authorization') || '') !== await sha256(`Bearer ${secret}`)) return new Response(null, { status: 401 });
  if (!config().ready) return new Response(null, { status: 503 });
  const db = dbClient();
  const rows = checked(await db.from('ebay_connections').select('*').eq('environment', config().environment).not('token_cipher', 'is', null).order('last_attempt_at', { nullsFirst: true }).limit(5));
  let synced = 0, failed = 0; const started = Date.now();
  for (const c of rows) {
    if (Date.now() - started > 90000) break;
    try { await withLease(db, c, token => syncOrders(db, c, token)); synced++; } catch { failed++; }
  }
  return new Response(JSON.stringify({ synced, failed }), { headers: { 'Content-Type': 'application/json' } });
}

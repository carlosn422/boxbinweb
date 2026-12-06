export type EbayEnvironment = 'sandbox' | 'production';
export const ebayScopes = ['https://api.ebay.com/oauth/api_scope', 'https://api.ebay.com/oauth/api_scope/sell.inventory', 'https://api.ebay.com/oauth/api_scope/sell.account.readonly', 'https://api.ebay.com/oauth/api_scope/sell.fulfillment.readonly', 'https://api.ebay.com/oauth/api_scope/commerce.identity.readonly'];
export class EbayError extends Error {
  constructor(public code: string, public status = 400, public detail?: string, public providerStatus?: number) { super(code); }
}
export function ebayConfig(env: (key: string) => string | undefined) {
  const environment: EbayEnvironment = env('EBAY_ENVIRONMENT') === 'production' ? 'production' : 'sandbox';
  const clientId = env('EBAY_CLIENT_ID') || '', secret = env('EBAY_CLIENT_SECRET') || '';
  const redirectName = env('EBAY_REDIRECT_NAME') || '', encryptionKey = env('EBAY_TOKEN_ENCRYPTION_KEY') || '';
  const webOrigin = env('EBAY_WEB_ORIGIN') || 'https://my.boxbin.app';
  const ready = env('EBAY_ENABLED') === 'true' && !!(clientId && secret && redirectName && encryptionKey)
    && (environment === 'sandbox' || (env('EBAY_PRODUCTION_ENABLED') === 'true' && !!env('EBAY_DELETION_VERIFY_TOKEN')));
  return { environment, clientId, secret, redirectName, encryptionKey, webOrigin, ready,
    api: environment === 'sandbox' ? 'https://api.sandbox.ebay.com' : 'https://api.ebay.com',
    auth: environment === 'sandbox' ? 'https://auth.sandbox.ebay.com' : 'https://auth.ebay.com',
    listingOrigin: environment === 'sandbox' ? 'https://www.sandbox.ebay.com' : 'https://www.ebay.com' };
}
export type EbayConfig = ReturnType<typeof ebayConfig>;
export const randomCode = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, '0')).join('');
export async function sha256(value: string) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))), b => b.toString(16).padStart(2, '0')).join('');
}
const bytes = (value: string) => Uint8Array.from(atob(value), c => c.charCodeAt(0));
const base64 = (value: Uint8Array) => btoa(String.fromCharCode(...value));
async function encryptionKey(value: string) {
  const raw = bytes(value);
  if (raw.length !== 32) throw new EbayError('EBAY_NOT_CONFIGURED', 503);
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
export async function encryptTokens(value: unknown, key: string, owner: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(owner) }, await encryptionKey(key), new TextEncoder().encode(JSON.stringify(value)));
  return `${base64(iv)}.${base64(new Uint8Array(cipher))}`;
}
export async function decryptTokens(value: string, key: string, owner: string) {
  const [iv, cipher] = value.split('.');
  const raw = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes(iv), additionalData: new TextEncoder().encode(owner) }, await encryptionKey(key), bytes(cipher));
  return JSON.parse(new TextDecoder().decode(raw));
}
export function authorizationUrl(config: EbayConfig, state: string) {
  const url = new URL('/oauth2/authorize', config.auth);
  url.search = new URLSearchParams({ client_id: config.clientId, redirect_uri: config.redirectName, response_type: 'code', scope: ebayScopes.join(' '), state }).toString();
  return url.toString();
}
export function returnUrl(config: EbayConfig, destination: string, result: string) {
  const url = new URL(destination === 'app' ? 'boxbin://ebay' : '/sales/ebay', config.webOrigin);
  url.searchParams.set('ebay', result);
  return url.toString();
}
export async function exchangeToken(config: EbayConfig, params: Record<string, string>) {
  const response = await fetch(`${config.api}/identity/v1/oauth2/token`, {
    method: 'POST', signal: AbortSignal.timeout(15000), headers: { Authorization: `Basic ${btoa(`${config.clientId}:${config.secret}`)}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params),
  });
  if (!response.ok) throw new EbayError(response.status === 400 ? 'EBAY_RECONNECT' : 'EBAY_UNAVAILABLE', response.status === 400 ? 409 : 502);
  const data = await response.json();
  if (!data.access_token) throw new EbayError('EBAY_UNAVAILABLE', 502);
  return data;
}
export async function ebayRequest(config: EbayConfig, token: string, path: string, method = 'GET', body?: unknown) {
  if (!path.startsWith('/') || path.startsWith('//')) throw new EbayError('EBAY_INVALID');
  const origin = path.startsWith('/commerce/identity/')
    ? (config.environment === 'sandbox' ? 'https://apiz.sandbox.ebay.com' : 'https://apiz.ebay.com')
    : config.api;
  const response = await fetch(origin + path, {
    method, signal: AbortSignal.timeout(15000), headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Content-Language': 'en-US', 'Accept-Language': 'en-US', 'X-EBAY-C-MARKETPLACE-ID': 'EBAY_US' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const data = response.status === 204 ? {} : await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = (data.errors || []).map((error: any) => error.message).filter((v: unknown) => typeof v === 'string').join(' ').slice(0, 600);
    throw new EbayError(response.status === 401 ? 'EBAY_RECONNECT' : response.status === 429 ? 'EBAY_RATE_LIMIT' : 'EBAY_PROVIDER_ERROR', response.status === 401 ? 409 : 502, detail, response.status);
  }
  return data;
}
export const conditionNames: Record<string, string> = { '1000': 'NEW', '1500': 'NEW_OTHER', '1750': 'NEW_WITH_DEFECTS', '2000': 'MANUFACTURER_REFURBISHED', '2500': 'SELLER_REFURBISHED', '3000': 'USED_EXCELLENT', '4000': 'USED_VERY_GOOD', '5000': 'USED_GOOD', '6000': 'USED_ACCEPTABLE', '7000': 'FOR_PARTS_OR_NOT_WORKING' };
export function validateDraft(value: any) {
  const title = String(value?.title || '').trim(), description = String(value?.description || '').trim();
  const quantity = Number(value?.quantity), price = String(value?.price || '').trim().replace(',', '.');
  if (!title || title.length > 80 || !description || description.length > 5000 || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 1000000
    || !/^\d+(\.\d{1,2})?$/.test(price) || Number(price) <= 0 || Number(price) > 1000000000
    || !/^\d+$/.test(String(value?.categoryId)) || !Object.values(conditionNames).includes(value?.condition)) throw new EbayError('EBAY_INVALID_DRAFT');
  const policies: Record<string, string> = {};
  for (const key of ['paymentPolicyId', 'returnPolicyId', 'fulfillmentPolicyId']) {
    if (typeof value[key] !== 'string' || !/^\d+$/.test(value[key])) throw new EbayError('EBAY_POLICIES_REQUIRED');
    policies[key] = value[key];
  }
  const location = String(value.location || '');
  if (!/^[A-Za-z0-9_-]{1,36}$/.test(location)) throw new EbayError('EBAY_LOCATION_REQUIRED');
  const imageUrls = Array.isArray(value.imageUrls) ? value.imageUrls : [];
  if (!imageUrls.length || imageUrls.length > 12 || !imageUrls.every((image: unknown) => {
    if (typeof image !== 'string' || image.length > 2000) return false;
    try { const u = new URL(image); return u.protocol === 'https:' && !u.username && !u.password && u.hostname.includes('.'); } catch { return false; }
  })) throw new EbayError('EBAY_IMAGE_REQUIRED');
  const aspects: Record<string, string[]> = {};
  for (const [name, values] of Object.entries(value.aspects || {})) {
    if (!name || name.length > 100 || !Array.isArray(values) || values.length > 30 || values.some(v => typeof v !== 'string' || !v.trim() || v.length > 200)) throw new EbayError('EBAY_INVALID_DRAFT');
    if (values.length) aspects[name] = values.map(v => v.trim());
  }
  return { title, description, quantity, price: Number(price).toFixed(2), categoryId: String(value.categoryId), condition: value.condition as string, conditionDescription: String(value.conditionDescription || '').slice(0, 1000), paymentPolicyId: policies.paymentPolicyId, returnPolicyId: policies.returnPolicyId, fulfillmentPolicyId: policies.fulfillmentPolicyId, location, imageUrls: imageUrls as string[], aspects };
}
export function orderLines(order: any) {
  const canceled = order.cancelStatus?.cancelState === 'CANCELED';
  if (!canceled && order.orderPaymentStatus !== 'PAID') return [];
  return (order.lineItems || []).map((line: any) => {
    if (!line.sku) return null;
    const quantity = Number(line.quantity), amount = Number(line.lineItemCost?.value);
    if (!order.orderId || !line.lineItemId || !Number.isSafeInteger(quantity) || quantity <= 0 || !Number.isFinite(amount) || amount < 0 || line.lineItemCost?.currency !== 'USD') throw new EbayError('EBAY_INVALID_ORDER');
    return { p_sku: line.sku, p_order: order.orderId, p_line: line.lineItemId, p_quantity: quantity, p_unit_price: Math.round(amount / quantity * 100) / 100, p_sold_at: order.creationDate || null, p_canceled: canceled, p_total: amount };
  }).filter(Boolean);
}
export const escapeHtml = (value: string) => value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

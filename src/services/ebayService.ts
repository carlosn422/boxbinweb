export interface EbayChoice { id: string; name: string }
export interface EbayListing { id: string; item_id: string; state: 'draft' | 'publishing' | 'active' | 'withdrawn'; listing_id: string | null }
export interface EbayStatus { configured: boolean; connected: boolean; environment: 'sandbox' | 'production'; username?: string; lastSync?: string; syncError?: string; listings: EbayListing[] }
export interface EbayOptions { payment: EbayChoice[]; returns: EbayChoice[]; shipping: EbayChoice[]; locations: EbayChoice[] }
export interface EbayCategory { conditions: EbayChoice[]; aspects: { name: string; required: boolean; selectionOnly: boolean; values: string[] }[] }
export interface EbayDraft { title: string; description: string; quantity: string; price: string; categoryId: string; condition: string; conditionDescription: string; paymentPolicyId: string; returnPolicyId: string; fulfillmentPolicyId: string; location: string; imageUrls: string[]; aspects: Record<string, string[]> }
export class EbayClientError extends Error {
  code: string; detail?: string;
  constructor(code: string, detail?: string) { super(code); this.code = code; this.detail = detail; }
}
export async function callEbay<T>(client: any, owner: string, action: string, payload: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await client.functions.invoke('boxbin-ebay', { body: { ...payload, action, owner } });
  if (error) {
    let body: any;
    try { body = await error.context?.clone().json(); } catch { /* Network errors have no response. */ }
    throw new EbayClientError(/^EBAY_[A-Z_]+$/.test(body?.code || '') ? body.code : 'EBAY_UNAVAILABLE', typeof body?.detail === 'string' ? body.detail.slice(0, 600) : undefined);
  }
  return data as T;
}
export function ebayMessage(error: unknown, t: (key: string, options?: any) => string) {
  const code = error instanceof EbayClientError ? error.code : 'EBAY_UNAVAILABLE';
  const message = t(`ebay.errors.${code}`, { defaultValue: t('ebay.errors.EBAY_UNAVAILABLE') });
  return error instanceof EbayClientError && error.detail ? `${message}\n${error.detail}` : message;
}
export const newEbayDraft = (item: { name: string; description?: string; quantity?: unknown; cuantity?: unknown; sale_price?: unknown; value?: unknown; imageUrl?: string | null }): EbayDraft => ({
  title: item.name.slice(0, 80), description: item.description || item.name, quantity: String(item.quantity ?? item.cuantity ?? 1), price: String(item.sale_price ?? item.value ?? ''),
  categoryId: '', condition: '', conditionDescription: '', paymentPolicyId: '', returnPolicyId: '', fulfillmentPolicyId: '', location: '', imageUrls: item.imageUrl?.startsWith('https://') ? [item.imageUrl] : [], aspects: {},
});

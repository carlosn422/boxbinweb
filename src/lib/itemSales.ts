export type ItemSaleStatus = 'not_for_sale' | 'for_sale' | 'sold';

export interface ItemSaleFields {
  sale_status?: ItemSaleStatus | null;
  sale_price?: string | number | null;
  sale_url?: string | null;
  sold_at?: string | null;
}

export function normalizeSaleStatus(status: unknown): ItemSaleStatus {
  if (status === 'for_sale' || status === 'sold') return status;
  return 'not_for_sale';
}

export function isItemInSalesList(status: unknown): boolean {
  return status === 'for_sale' || status === 'sold';
}

export function normalizeSaleUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed) && !/^https?:\/\//i.test(trimmed)) return '';
  const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(withProtocol);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    if (parsed.username || parsed.password || !parsed.hostname.includes('.')) return '';
    return parsed.toString();
  } catch {
    return '';
  }
}

export function getSaleStoreLabel(url: string | null | undefined): string {
  if (!url) return '';
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^www\./, '');
    if (/^(?:[^.]+\.)?ebay\.(?:com|co\.uk|ca|de|fr|com\.au)$/.test(host)) return 'eBay';
    if (/^(?:[^.]+\.)?amazon\.(?:com|co\.uk|ca|de|fr|com\.au|com\.mx)$/.test(host)) return 'Amazon';
    if (['facebook.com', 'm.facebook.com', 'fb.com'].includes(host)) return 'Facebook';
    if (/^(?:[^.]+\.)?mercari\.(?:com|co\.uk|ca|de|fr|com\.au|com\.mx)$/.test(host)) return 'Mercari';
    if (/^(?:[^.]+\.)?poshmark\.(?:com|co\.uk|ca|de|fr|com\.au|com\.mx)$/.test(host)) return 'Poshmark';
    if (/^(?:[^.]+\.)?etsy\.(?:com|co\.uk|ca|de|fr|com\.au|com\.mx)$/.test(host)) return 'Etsy';
    if (/^(?:[^.]+\.)?mercadolibre\.(?:com|co\.uk|ca|de|fr|com\.au|com\.mx)$/.test(host)) return 'Mercado Libre';
    return host.split('.')[0] || 'Link';
  } catch {
    return 'Link';
  }
}

export function readSalePrice(raw: unknown): number | null {
  let value = String(raw ?? '').trim().replace(/^\$\s*/, '').replace(/\s+USD$/i, '').trim();
  if (!value) return null;
  if (/^\d{1,3}(,\d{3})+(\.\d{1,2})?$/.test(value)) value = value.replace(/,/g, '');
  else if (/^\d{1,3}(\.\d{3})+,\d{1,2}$/.test(value)) value = value.replace(/\./g, '').replace(',', '.');
  else if (/^\d+,\d{1,2}$/.test(value)) value = value.replace(',', '.');
  if (!/^\d+(\.\d{1,2})?$/.test(value)) return null;
  const number = Number(value);
  return Number.isFinite(number) && number <= 1000000000 ? number : null;
}

export function parseSalePrice(price: unknown, fallbackValue?: unknown): number {
  return readSalePrice(price == null || String(price).trim() === '' ? fallbackValue : price) ?? 0;
}

export function saleQuantity(item: { quantity?: unknown; cuantity?: unknown }): number {
  const raw = item.quantity ?? item.cuantity ?? 1;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : 0;
}

export interface SaleRecord {
  source?: 'manual' | 'ebay';
  total_amount?: number | null;
  id: string; item_id: string; owner_id: string; item_name: string;
  quantity: number; unit_price: number; currency: string; sold_at: string;
  reversed_at: string | null; stock_applied: boolean;
}

export function salesTotals(items: Array<ItemSaleFields & { quantity?: unknown; cuantity?: unknown; value?: unknown }>, history: SaleRecord[]) {
  const listed = items.filter(i => i.sale_status === 'for_sale');
  const sold = history.filter(s => !s.reversed_at);
  return {
    forSaleCount: listed.length,
    forSaleTotal: listed.reduce((n, i) => n + parseSalePrice(i.sale_price, i.value) * saleQuantity(i), 0),
    soldCount: sold.reduce((n, s) => n + Number(s.quantity), 0),
    soldTotal: sold.reduce((n, s) => n + (s.total_amount != null ? Number(s.total_amount) : Math.round(Number(s.unit_price) * Number(s.quantity) * 100) / 100), 0),
  };
}

export function buildSalePayload(input: {
  enabled: boolean;
  status?: ItemSaleStatus;
  salePrice?: string | number | null;
  saleUrl?: string | null;
  fallbackValue?: string | number | null;
  previousSoldAt?: string | null;
}): {
  sale_status: ItemSaleStatus;
  sale_price: string | null;
  sale_url: string | null;
  sold_at: string | null;
} {
  if (!input.enabled || input.status === 'not_for_sale') {
    return {
      sale_status: 'not_for_sale',
      sale_price: null,
      sale_url: null,
      sold_at: null,
    };
  }
  const nextStatus: ItemSaleStatus = input.status === 'sold' ? 'sold' : 'for_sale';
  const cleanPriceStr = String(input.salePrice ?? '').trim();
  const cleanFallbackStr = String(input.fallbackValue ?? '').trim();
  const price = readSalePrice(cleanPriceStr || cleanFallbackStr || '0');
  if (price === null) throw new Error('SALES_INVALID_PRICE');
  const effectivePrice = price.toFixed(2);
  const normalizedUrl = normalizeSaleUrl(input.saleUrl);
  if (input.saleUrl?.trim() && !normalizedUrl) throw new Error('SALES_INVALID_URL');

  return {
    sale_status: nextStatus,
    sale_price: effectivePrice,
    sale_url: normalizedUrl || null,
    sold_at:
      nextStatus === 'sold'
        ? input.previousSoldAt || new Date().toISOString()
        : null,
  };
}

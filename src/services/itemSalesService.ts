import type { SaleRecord } from '../lib/itemSales';

// The server owns stock changes and receipt idempotency. Used by web and native.
export async function loadSaleHistory(client: any, owner: string): Promise<SaleRecord[]> {
  const rows: SaleRecord[] = [];
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await client.from('item_sales').select('*').eq('owner_id', owner)
      .order('sold_at', { ascending: false }).order('id').range(offset, offset + 499);
    if (error) throw error;
    rows.push(...data);
    if (data.length < 500) return rows;
  }
}
export async function recordItemSale(client: any, input: { itemId: string; quantity: number; unitPrice: number; requestId: string; expectedQuantity: number }) {
  const { data, error } = await client.rpc('inventory_record_sale', {
    p_item: input.itemId, p_quantity: input.quantity, p_unit_price: input.unitPrice,
    p_request: input.requestId, p_expected_quantity: input.expectedQuantity,
  });
  if (error) throw error;
  return data;
}
export async function reverseItemSale(client: any, id: string) {
  const { data, error } = await client.rpc('inventory_reverse_sale', { p_sale: id });
  if (error) throw error;
  return data;
}
export function saleError(error: unknown, t: (key: string) => string) {
  const message = error && typeof error === 'object' && 'message' in error ? String(error.message) : '';
  const code = message.match(/SALES_[A-Z_]+/)?.[0];
  return t(code ? `sales.errors.${code}` : 'sales.updateError');
}

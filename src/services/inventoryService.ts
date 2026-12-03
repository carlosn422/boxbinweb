import { v4 as uuid } from 'uuid';
import { supabase } from '@/lib/supabase';
import i18n from 'i18next';

type InventoryTable = 'bins' | 'items' | 'locations';
type Fields = Record<string, unknown>;

function requireOwner(owner: string | undefined): asserts owner is string {
  if (!owner) throw new Error(String(i18n.t('inventory.sessionRequired')));
}

// Screens that filter or calculate totals locally need the complete inventory.
// A unique tie-breaker keeps equal names/dates from shifting across pages.
export async function readInventoryRows<T>(
  table: InventoryTable,
  owner: string | undefined,
  options: { columns?: string; binId?: string; orderBy?: string; ascending?: boolean } = {},
): Promise<T[]> {
  requireOwner(owner);
  const rows: T[] = [];
  const pageSize = 500;
  const orderBy = options.orderBy || 'id';
  for (let offset = 0; ; offset += pageSize) {
    let query = supabase.from(table).select(options.columns || '*').eq('userId', owner);
    if (options.binId) query = query.eq('binId', options.binId);
    query = query.order(orderBy, { ascending: options.ascending ?? true });
    if (orderBy !== 'id') query = query.order('id', { ascending: true });
    const { data, error } = await query.range(offset, offset + pageSize - 1);
    if (error) throw error;
    if (!Array.isArray(data)) throw new Error(String(i18n.t('inventory.recordUnavailable')));
    rows.push(...data as T[]);
    if (data.length < pageSize) return rows;
  }
}

// IDs are supplied explicitly: imported inventory tables may have no ID default.
export async function createInventoryRecord(table: InventoryTable, owner: string | undefined, fields: Fields) {
  requireOwner(owner);
  const { data, error } = await supabase.from(table)
    .insert({ ...fields, id: uuid(), userId: owner, createdAt: new Date().toISOString() })
    .select().single();
  if (error) throw error;
  if (!data?.id) throw new Error(String(i18n.t('inventory.recordUnavailable')));
  return data;
}

export async function updateInventoryRecord(table: InventoryTable, owner: string | undefined, id: string, fields: Fields) {
  requireOwner(owner);
  // Do not let a form move a record to another account or replace its identity.
  const { id: _id, userId: _owner, createdAt: _createdAt, ...patch } = fields;
  const { data, error } = await supabase.from(table).update({ ...patch, updatedAt: new Date().toISOString() })
    .eq('id', id).eq('userId', owner).select().single();
  if (error) throw error;
  if (!data?.id) throw new Error(String(i18n.t('inventory.recordUnavailable')));
  return data;
}

export async function deleteInventoryRecord(table: InventoryTable, owner: string | undefined, id: string) {
  requireOwner(owner);
  // Database triggers handle related records in the same transaction. Never
  // delete children first in the browser: failure could leave a half-empty bin.
  const { data, error } = table === 'items'
    ? await supabase.from(table).delete().eq('id', id).eq('userId', owner).select('id').single()
    : await supabase.rpc('inventory_delete_record', { p_table: table, p_owner: owner, p_id: id });
  if (error) throw error;
  if (!data?.id) throw new Error(String(i18n.t('inventory.recordUnavailable')));
}

export function inventoryError(error: unknown, fallback: string): string {
  const message = error && typeof error === 'object' && 'message' in error ? error.message : null;
  return typeof message === 'string' && message ? `${fallback}: ${message}` : fallback;
}

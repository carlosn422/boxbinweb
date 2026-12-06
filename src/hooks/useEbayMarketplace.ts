import { useCallback, useEffect, useRef, useState } from 'react';
import { callEbay, newEbayDraft, type EbayCategory, type EbayChoice, type EbayDraft, type EbayOptions, type EbayStatus } from '../services/ebayService';

export function useEbayMarketplace(client: any, owner: string | undefined) {
  const [status, setStatus] = useState<EbayStatus | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [options, setOptions] = useState<EbayOptions | null>(null);
  const [categories, setCategories] = useState<EbayChoice[]>([]);
  const [details, setDetails] = useState<EbayCategory | null>(null);
  const [draft, setDraft] = useState<EbayDraft | null>(null);
  const [itemId, setItemId] = useState('');
  const generation = useRef(0), locked = useRef(false);
  const run = useCallback(async <T,>(action: string, payload: Record<string, unknown> = {}): Promise<T | undefined> => {
    if (!owner || locked.current) return;
    const current = generation.current;
    locked.current = true; setBusy(true); setError(null);
    try {
      const result = await callEbay<T>(client, owner, action, payload);
      return current === generation.current ? result : undefined;
    } catch (e) { if (current === generation.current) setError(e); }
    finally { if (current === generation.current) { locked.current = false; setBusy(false); } }
  }, [client, owner]);
  const refresh = useCallback(async () => { const next = await run<EbayStatus>('status'); if (next) setStatus(next); }, [run]);
  useEffect(() => {
    generation.current++; locked.current = false; setBusy(false); setStatus(null); setDraft(null); setItemId(''); setOptions(null); setCategories([]); setDetails(null);
    void refresh();
    return () => { generation.current++; };
  }, [refresh]);
  const loadOptions = async () => { const result = await run<EbayOptions>('options'); if (result) setOptions(result); };
  const chooseItem = (id: string, item: Parameters<typeof newEbayDraft>[0]) => {
    setItemId(id); setDraft(newEbayDraft(item)); setDetails(null); setCategories([]);
    void loadOptions();
  };
  const searchCategories = async (query: string) => { const result = await run<{ categories: EbayChoice[] }>('categories', { query }); if (result) setCategories(result.categories); };
  const selectCategory = async (categoryId: string) => {
    setDraft(d => d ? { ...d, categoryId, condition: '', aspects: {} } : d); setDetails(null);
    const result = await run<EbayCategory>('category', { categoryId }); if (result) setDetails(result);
  };
  const createLocation = async (postalCode: string) => { const result = await run<EbayOptions>('location', { postalCode }); if (result) setOptions(result); };
  const mutate = async (action: string, payload: Record<string, unknown> = {}) => {
    const result = await run(action, payload);
    if (result) { if (action === 'publish') setDraft(null); await refresh(); return true; }
    return false;
  };
  return { status, error, busy, options, categories, details, draft, itemId, setDraft, run, refresh, loadOptions, chooseItem, searchCategories, selectCategory, createLocation, mutate };
}

import { supabase } from '@/lib/supabase';
import { COPILOT_TOKEN_COSTS } from '@/lib/copilotPlans';

export type CallTokenPackage = { id: string; tokens: number; amount: number; currency: string };

export function callMinutesForTokens(tokens: number, blockCost = COPILOT_TOKEN_COSTS.voiceBlock30s as number) {
  if (!Number.isFinite(tokens) || tokens < 0 || !Number.isFinite(blockCost) || blockCost <= 0) return 0;
  return Math.floor(tokens / blockCost) / 2;
}

/** Same authenticated catalog as checkout; no hardcoded packs or prices. */
export async function loadCallTokenPackages(signal?: AbortSignal): Promise<CallTokenPackage[]> {
  const { data, error } = await supabase.functions.invoke('boxbin-billing', { body: { operation: 'plans' }, signal });
  if (error || !Array.isArray(data)) throw new Error('TOKEN_PACKAGES_UNAVAILABLE');
  return data.filter(p => /^price_[a-zA-Z0-9]+$/.test(p.id || '') && !p.recurring && p.active !== false
    && Number.isSafeInteger(Number(p.metadata?.tokens)) && Number(p.metadata.tokens) > 0
    && Number.isSafeInteger(p.unit_amount) && p.unit_amount > 0 && /^[a-z]{3}$/i.test(p.currency || ''))
    .map(p => ({ id: p.id, tokens: Number(p.metadata.tokens), amount: p.unit_amount, currency: p.currency }))
    .sort((a, b) => a.tokens - b.tokens || a.amount - b.amount);
}

export function tokenPurchasePath(priceId?: string) {
  if (!priceId) return '/tokens-ai';
  if (!/^price_[a-zA-Z0-9]+$/.test(priceId)) throw new Error('INVALID_TOKEN_PACKAGE');
  return `/tokens-ai?price=${encodeURIComponent(priceId)}`;
}

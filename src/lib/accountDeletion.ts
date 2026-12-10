import { supabase } from './supabase';

export type DeletionStatus = { receipt?: string; status: 'not_found' | 'cleanup_pending' | 'completed' };
export async function deletionRequest(body: Record<string, unknown>): Promise<DeletionStatus> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  let response;
  try { response = await supabase.functions.invoke('boxbin-delete-account', { body, signal: controller.signal }); }
  finally { clearTimeout(timer); }
  const { data, error } = response;
  if (error) {
    let code = 'ACCOUNT_UNAVAILABLE';
    try { code = (await error.context?.json())?.code || code; } catch { /* no response */ }
    throw new Error(code);
  }
  if (!data || !['not_found', 'cleanup_pending', 'completed'].includes(data.status)) throw new Error('ACCOUNT_UNAVAILABLE');
  return data;
}
export async function deleteAccount(receipt: string, appleRefreshToken?: string) {
  try {
    return await deletionRequest({ operation: 'delete', receipt, confirm: 'DELETE',
      ...(appleRefreshToken ? { apple: { platform: 'web', refreshToken: appleRefreshToken } } : {}) });
  } catch (error) {
    // A lost response after COMMIT is not a failed deletion. Recover by receipt.
    try {
      const state = await deletionRequest({ operation: 'status', receipt });
      if (state.status !== 'not_found') return state;
    } catch { /* keep the original error and receipt for a safe retry */ }
    throw error;
  }
}

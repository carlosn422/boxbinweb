import { copilotText as ct } from '@/lib/copilotI18n';

const SETUP_KEY = 'boxbin.web.permissions.setup.v1';
const ATTEMPT_KEY = `${SETUP_KEY}.microphone`;
let setupDone = false;
let attempted = false;
let sessionGrant = false;
let pending: Promise<boolean> | null = null;
const read = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };
const write = (key: string) => { try { localStorage.setItem(key, 'done'); } catch { /* Private browsing: keep the in-memory decision. */ } };

export async function needsPermissionSetup(): Promise<boolean> {
  if (setupDone || read(SETUP_KEY) === 'done') return false;
  // Existing users may have granted access before this setup screen existed.
  if (await microphonePermission() === 'granted') {
    finishPermissionSetup();
    return false;
  }
  return !setupDone && read(SETUP_KEY) !== 'done';
}
export function finishPermissionSetup() { setupDone = true; write(SETUP_KEY); }
export function openPermissionSettings() { window.dispatchEvent(new Event('boxbin:permissions')); }

export async function microphonePermission(): Promise<PermissionState | 'unknown'> {
  try { return (await navigator.permissions.query({ name: 'microphone' as PermissionName })).state; }
  catch { return 'unknown'; }
}

// Only the initial configuration button may request browser permission.
// Persist attempts, not grants: a saved preference cannot authorize a recording.
export function requestStartupPermissions(): Promise<boolean> {
  if (pending) return pending;
  pending = (async () => {
    const state = await microphonePermission();
    if (state === 'granted') { finishPermissionSetup(); return true; }
    if (state === 'denied' || attempted || read(ATTEMPT_KEY) === 'done') {
      finishPermissionSetup();
      return false;
    }
    attempted = true;
    write(ATTEMPT_KEY);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      stream.getTracks().forEach(track => track.stop());
      sessionGrant = true;
      return true;
    } catch { return false; }
    finally { finishPermissionSetup(); }
  })().finally(() => { pending = null; });
  return pending;
}

export async function requireMicrophonePermission() {
  const state = await microphonePermission();
  if (state === 'granted' || (state === 'unknown' && sessionGrant)) return;
  throw new Error(ct('micPermissionSettings'));
}

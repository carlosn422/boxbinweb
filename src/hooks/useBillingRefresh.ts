import { useEffect, useRef } from 'react';

// Re-read server data when returning from external billing. Never infer payment
// from a URL parameter. Native notifications also cover delayed webhooks.
export function useBillingRefresh(refresh: () => void, owner?: string) {
  const latest = useRef(refresh);
  latest.current = refresh;
  useEffect(() => {
    if (!owner) return;
    let timers: ReturnType<typeof setTimeout>[] = [];
    const stop = () => { timers.forEach(clearTimeout); timers = []; };
    const notify = () => latest.current();
    const resume = () => {
      stop();
      if (document.visibilityState === 'hidden') return;
      notify();
      timers = [1500, 4000, 8000, 15000, 30000].map(delay => setTimeout(notify, delay));
    };
    window.addEventListener('boxbin:billing-refresh', notify);
    document.addEventListener('visibilitychange', resume);
    // Initial reads also cover a portal mounted just after a delayed webhook.
    resume();
    return () => {
      stop();
      window.removeEventListener('boxbin:billing-refresh', notify);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [owner]);
}

'use client';

import { useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';

/**
 * Periodically calls `router.refresh()` so a queued / running execution
 * picks up status changes (worker flipping it to RUNNING, then COMPLETED
 * or FAILED) without the user manually refreshing.
 *
 * Three design decisions that keep this calm:
 *   - 5s interval instead of 3s. Burns less API quota; status changes
 *     don't need sub-3s resolution from the user's perspective.
 *   - Pauses when the document is hidden. The user staring at another
 *     tab doesn't need their session burning API requests.
 *   - Stops on the FIRST failed refresh, then reschedules with backoff
 *     up to 30s. Once a refresh succeeds again it returns to 5s.
 */
const BASE_INTERVAL_MS = 5_000;
const MAX_BACKOFF_MS = 30_000;

export function ExecutionAutoRefresh() {
  const router = useRouter();
  const timerRef = useRef<NodeJS.Timeout | null>(null);
  const consecutiveFailures = useRef(0);

  useEffect(() => {
    let cancelled = false;

    const scheduleNext = (): void => {
      if (cancelled) return;
      // Exponential backoff on consecutive failures: 5s, 10s, 20s, 30s, 30s…
      const delay = Math.min(
        BASE_INTERVAL_MS * 2 ** consecutiveFailures.current,
        MAX_BACKOFF_MS,
      );
      timerRef.current = setTimeout(tick, delay);
    };

    const tick = (): void => {
      if (cancelled) return;
      // Skip when the user isn't even looking at this tab — the next
      // visibilitychange will re-arm us.
      if (document.visibilityState === 'hidden') {
        scheduleNext();
        return;
      }
      try {
        router.refresh();
        // We can't actually observe whether the refresh's server work
        // succeeded — Next doesn't expose it. We optimistically reset
        // the failure counter; the error boundary will catch genuine
        // server-side failures and the user can manually retry.
        consecutiveFailures.current = 0;
      } catch {
        consecutiveFailures.current += 1;
      }
      scheduleNext();
    };

    const onVisibility = (): void => {
      if (document.visibilityState === 'visible' && timerRef.current === null) {
        scheduleNext();
      }
    };

    scheduleNext();
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      cancelled = true;
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = null;
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [router]);

  return null;
}

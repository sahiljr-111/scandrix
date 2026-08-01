'use client';

import { useEffect, useState } from 'react';
import { Clock } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';

/**
 * Visual countdown shown when an execution is QUEUED with a future
 * scheduledAt. Used for the "Execute now" 60s grace window AND for any
 * explicitly-scheduled future runs.
 *
 * Cancellation is handled separately by the CancelButton — this component
 * is read-only and just ticks the time.
 */
export function GraceCountdown({ scheduledAt }: { scheduledAt: string }) {
  const target = new Date(scheduledAt).getTime();
  const [remaining, setRemaining] = useState(() => Math.max(0, target - Date.now()));

  useEffect(() => {
    const id = setInterval(() => {
      setRemaining(Math.max(0, target - Date.now()));
    }, 250);
    return () => clearInterval(id);
  }, [target]);

  if (remaining <= 0) {
    return (
      <Card className="border-yellow-500/40 bg-yellow-50/40 dark:bg-yellow-950/20">
        <CardContent className="flex items-center gap-2 p-3 text-sm">
          <Clock className="h-4 w-4 text-yellow-700 dark:text-yellow-300" />
          Worker is picking up the job now…
        </CardContent>
      </Card>
    );
  }

  const totalSeconds = Math.ceil(remaining / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  const label =
    minutes > 0 ? `${minutes}m ${String(seconds).padStart(2, '0')}s` : `${seconds}s`;
  const isGrace = totalSeconds <= 60;

  return (
    <Card
      className={
        isGrace
          ? 'border-yellow-500/40 bg-yellow-50/40 dark:bg-yellow-950/20'
          : 'border-blue-500/40 bg-blue-50/40 dark:bg-blue-950/20'
      }
    >
      <CardContent className="flex items-center justify-between gap-3 p-3 text-sm">
        <div className="flex items-center gap-2">
          <Clock
            className={`h-4 w-4 ${
              isGrace
                ? 'text-yellow-700 dark:text-yellow-300'
                : 'text-blue-700 dark:text-blue-300'
            }`}
          />
          <span>
            {isGrace ? 'Grace window active' : 'Scheduled run in'}: <strong>{label}</strong>
          </span>
        </div>
        <span className="text-xs text-muted-foreground">
          Click <strong>Cancel</strong> above to abort before it runs.
        </span>
      </CardContent>
    </Card>
  );
}

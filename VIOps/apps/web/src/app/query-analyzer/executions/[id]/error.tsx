'use client';

import { useEffect } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';

/**
 * Error boundary for the execution detail page.
 *
 * Without this file Next.js would either:
 *   - render the global error page (an alarming "Application error")
 *   - OR, before our page.tsx fix, render the `notFound()` page — which
 *     mis-implied that the row had disappeared from the DB
 *
 * The execution detail page polls every 3s while in QUEUED/RUNNING. A
 * single transient API hiccup during that window would otherwise wipe
 * the page. Here we render a calm "couldn't refresh, try again" panel
 * and offer a one-click retry that calls Next's `reset()` to re-run
 * the route's server components.
 */
export default function ExecutionDetailErrorBoundary({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    // Surface the underlying error in the browser console for debugging.
    // The digest is what Next.js uses to correlate with server logs.
    // eslint-disable-next-line no-console
    console.error('Execution detail load failed:', error, error.digest);
  }, [error]);

  return (
    <div className="flex min-h-[60vh] items-center justify-center px-4">
      <Card className="max-w-md border-warning/40 bg-warning/5">
        <CardContent className="flex flex-col items-center gap-4 px-6 py-10 text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-full bg-warning/15 text-amber-700 dark:text-amber-300">
            <AlertTriangle className="h-5 w-5" />
          </div>
          <div className="space-y-1">
            <h2 className="text-base font-semibold">Couldn&apos;t load this execution</h2>
            <p className="text-xs text-muted-foreground">
              {error.message ||
                'The API didn’t respond. This usually clears in a second or two — in dev mode it can happen when ts-node-dev reloads the API.'}
            </p>
            <p className="text-[11px] text-muted-foreground">
              Your execution data is fine — this is just a transient fetch error, not a missing row.
            </p>
          </div>
          <Button variant="outline" size="sm" onClick={() => reset()}>
            <RefreshCw className="h-3 w-3" /> Try again
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}

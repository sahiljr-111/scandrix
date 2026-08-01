import { AlertTriangle, ListChecks } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/page-header';
import { listQueryExecutions } from '@/lib/api-client';
import { ExecutionsTable } from './executions-table';

export const dynamic = 'force-dynamic';

export default async function ExecutionsPage() {
  // Don't silently swallow API errors — that masks real problems as
  // "empty list" and makes it look like rows have disappeared from history.
  // Distinguish "API call failed" (banner) from "0 rows returned" (empty
  // state) so the user knows whether to retry or to actually submit something.
  let items: Awaited<ReturnType<typeof listQueryExecutions>>['items'] = [];
  let errorMessage: string | null = null;
  try {
    const data = await listQueryExecutions();
    items = data.items;
  } catch (err) {
    errorMessage = err instanceof Error ? err.message : 'Failed to load executions.';
  }

  return (
    <div className="space-y-6">
      <PageHeader
        breadcrumbs={[{ label: 'Query Analyzer', href: '/query-analyzer' }, { label: 'Executions' }]}
        title="Executions"
        description="Every query you've submitted or run through the analyzer. Rejected submissions are kept here so you can read the reviewer's reason and resubmit."
        meta={
          errorMessage ? (
            <span className="inline-flex items-center gap-1.5 text-destructive">
              <AlertTriangle className="h-3 w-3" /> Couldn&apos;t load list
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block h-1.5 w-1.5 rounded-full bg-success" />
              Showing {items.length}
            </span>
          )
        }
      />

      {errorMessage ? (
        <Card className="border-destructive/40 bg-destructive/5">
          <CardContent className="flex flex-col items-center justify-center gap-3 px-4 py-12 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-full bg-destructive/10 text-destructive">
              <AlertTriangle className="h-5 w-5" />
            </div>
            <div className="space-y-1">
              <div className="text-sm font-semibold text-destructive">
                Couldn&apos;t reach the API
              </div>
              <p className="text-xs text-muted-foreground">{errorMessage}</p>
              <p className="text-[11px] text-muted-foreground">
                This usually means the API process restarted (dev mode) or your session is no
                longer valid. Refresh the page to retry.
              </p>
            </div>
          </CardContent>
        </Card>
      ) : items.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center px-4 py-16 text-center">
            <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-accent text-accent-foreground">
              <ListChecks className="h-6 w-6" />
            </div>
            <div className="text-lg font-semibold">No executions yet</div>
            <p className="mt-1 max-w-sm text-sm text-muted-foreground">
              Analyze a query and submit it for review (or run it directly if you&apos;re DEVOPS) —
              the history will show up here.
            </p>
          </CardContent>
        </Card>
      ) : (
        <ExecutionsTable rows={items} />
      )}
    </div>
  );
}

import { notFound } from 'next/navigation';
import { CheckCheck } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/page-header';
import { getCurrentUser, listQueryExecutions } from '@/lib/api-client';
import { ApprovalsTable } from './approvals-table';

export const dynamic = 'force-dynamic';

/**
 * DEVOPS-only queue of PENDING_APPROVAL executions. The middleware already
 * redirects unauthenticated users; here we double-check the role and
 * notFound() for NORMAL users so the page doesn't even render.
 */
export default async function ApprovalsPage() {
  const me = await getCurrentUser();
  if (me.role !== 'DEVOPS') notFound();

  // `scope=others` so DEVOPS only see submissions from OTHER people here —
  // their own work still lives at /query-analyzer/executions. No status
  // filter on the API side: the table renders ALL statuses (pending,
  // approved/queued/running/completed, rejected, failed) and a status
  // dropdown lets the reviewer narrow the view. Default filter on the
  // client side is "Pending review" so the page still opens as a work
  // queue, but the history of who was approved / rejected stays one click
  // away.
  const data = await listQueryExecutions({ scope: 'others' }).catch(() => ({
    items: [],
    total: 0,
  }));

  const pendingCount = data.items.filter((i) => i.status === 'PENDING_APPROVAL').length;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Approvals"
        description="Submissions from other users — pending review, plus the history of approved and rejected requests. Filter by status to see just what's waiting on you."
        meta={
          <span className="inline-flex items-center gap-1.5">
            <span
              className={`inline-block h-1.5 w-1.5 rounded-full ${
                pendingCount > 0 ? 'bg-warning' : 'bg-muted'
              }`}
            />
            {pendingCount} pending · {data.items.length} total
          </span>
        }
      />

      {data.items.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center px-4 py-16 text-center">
            <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-success/15 text-success">
              <CheckCheck className="h-6 w-6" />
            </div>
            <div className="text-lg font-semibold">No submissions yet</div>
            <p className="mt-1 max-w-sm text-sm text-muted-foreground">
              When a developer submits a query for review it&apos;ll land here. You&apos;ll see
              the static-validator assessment, their justification, and a single approve / reject
              action.
            </p>
          </CardContent>
        </Card>
      ) : (
        <ApprovalsTable rows={data.items} />
      )}
    </div>
  );
}

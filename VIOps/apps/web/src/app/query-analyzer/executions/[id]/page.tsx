import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AlertTriangle, Calendar, Clock, Code, Database, ShieldX } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/page-header';
import { StatCard } from '@/components/ui/stat-card';
import {
  ApiError,
  getCurrentUser,
  getQueryExecution,
  type QueryRiskLevel,
} from '@/lib/api-client';
import { formatDate } from '@/lib/utils';
import { ExecutionStatusBadge } from '../_status-badge';
import { ApprovalActions } from './approval-actions';
import { ExecutionAutoRefresh } from './auto-refresh';
import { CancelButton } from './cancel-button';
import { GraceCountdown } from './grace-countdown';

export const dynamic = 'force-dynamic';

// Polling is only useful for states that change on their own (worker is
// working in the background). Human-gated states (PENDING_APPROVAL,
// REJECTED) and terminal states should not auto-refresh — the 3s server
// round-trip burns API quota for no reason and, worse, turns a single
// transient hiccup into a hard `notFound()` redirect that strips the
// layout chrome until the next manual navigation.
const NO_POLLING_STATES = new Set([
  'COMPLETED',
  'FAILED',
  'CANCELLED',
  'PENDING_APPROVAL',
  'REJECTED',
]);

function riskVariant(level: QueryRiskLevel) {
  if (level === 'CRITICAL') return 'destructive' as const;
  if (level === 'HIGH' || level === 'MEDIUM') return 'warning' as const;
  if (level === 'SAFE') return 'success' as const;
  return 'outline' as const;
}

export default async function ExecutionDetailPage({ params }: { params: { id: string } }) {
  // Fetch separately so a transient `/auth/me` blip doesn't kill the
  // execution view — and so we can classify errors precisely.
  let exec: Awaited<ReturnType<typeof getQueryExecution>>;
  try {
    exec = await getQueryExecution(params.id);
  } catch (err) {
    // Only 404s should render the "Not found" page. Anything else
    // (5xx, network blip, dev-mode API restart, throttler 429) used to
    // also `notFound()` here — which made a real execution appear to
    // vanish during the worker's QUEUED → RUNNING → COMPLETED polling
    // window. Now we `throw`, which lets the route's `error.tsx` boundary
    // render a graceful retry UI instead of the misleading 404.
    if (err instanceof ApiError && err.status === 404) {
      notFound();
    }
    throw err;
  }
  const me = await getCurrentUser();

  const shouldPoll = !NO_POLLING_STATES.has(exec.status);
  const isPendingApproval = exec.status === 'PENDING_APPROVAL';
  const isDevops = me.role === 'DEVOPS';

  return (
    <div className="space-y-6">
      {shouldPoll && <ExecutionAutoRefresh />}

      <PageHeader
        breadcrumbs={[
          { label: 'Query Analyzer', href: '/query-analyzer' },
          { label: 'Executions', href: '/query-analyzer/executions' },
          { label: exec.id.substring(0, 8) },
        ]}
        title="Execution"
        badge={
          <span className="flex items-center gap-2">
            <ExecutionStatusBadge status={exec.status} />
            {exec.assessment && (
              <Badge variant={riskVariant(exec.assessment.riskLevel)}>
                {exec.assessment.riskLevel}
              </Badge>
            )}
          </span>
        }
        meta={
          exec.assessment && (
            <>
              <span className="inline-flex items-center gap-1.5">
                <Database className="h-3 w-3" />
                Source assessment
                <Link
                  href={`/query-analyzer?assessment=${exec.assessmentId}`}
                  className="text-primary hover:underline"
                >
                  open
                </Link>
              </span>
              <span className="inline-flex items-center gap-1.5">
                Target: <Badge variant="outline">{exec.assessment.targetDb.label}</Badge>
                <code className="rounded bg-muted px-1.5 py-0.5 text-[11px]">
                  {exec.assessment.targetDb.databaseName}
                </code>
              </span>
            </>
          )
        }
        actions={exec.status === 'QUEUED' ? <CancelButton executionId={exec.id} /> : undefined}
      />

      {isPendingApproval && isDevops && (
        <ApprovalActions
          executionId={exec.id}
          defaultScheduledAt={exec.scheduledAt}
          defaultChunkSize={exec.batchSize}
          riskLevel={exec.assessment?.riskLevel ?? 'LOW'}
          targetEnvironment={exec.assessment?.targetDb.environment}
        />
      )}

      {isPendingApproval && !isDevops && (
        <Card className="border-warning/40 bg-warning/5">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-amber-700 dark:text-amber-300">
              <Clock className="h-4 w-4" />
              Waiting for review
            </CardTitle>
            <CardDescription>
              A DEVOPS reviewer has been notified. You&apos;ll see the status flip to{' '}
              <code>QUEUED</code> once approved (or <code>REJECTED</code> with a reason if not).
            </CardDescription>
          </CardHeader>
        </Card>
      )}

      {exec.status === 'REJECTED' && (
        <Card className="border-destructive/30 bg-destructive/5">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-destructive">
              <ShieldX className="h-4 w-4" />
              Submission rejected
            </CardTitle>
            <CardDescription>
              Rejected by reviewer{exec.approvedAt ? ` on ${formatDate(exec.approvedAt)}` : ''}. Edit
              your SQL and re-submit if you want another review.
            </CardDescription>
          </CardHeader>
          {exec.rejectionReason && (
            <CardContent>
              <pre className="whitespace-pre-wrap rounded-lg border border-destructive/30 bg-card p-3 text-sm">
                {exec.rejectionReason}
              </pre>
            </CardContent>
          )}
        </Card>
      )}

      {exec.status === 'QUEUED' && exec.scheduledAt && (
        <GraceCountdown scheduledAt={exec.scheduledAt} />
      )}

      <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
        <StatCard
          label="Scheduled"
          value={<span className="text-sm font-medium">{formatDate(exec.scheduledAt)}</span>}
          icon={Calendar}
          tone="primary"
        />
        <StatCard
          label="Started"
          value={<span className="text-sm font-medium">{formatDate(exec.startedAt)}</span>}
          icon={Clock}
          tone="neutral"
        />
        <StatCard
          label="Completed"
          value={<span className="text-sm font-medium">{formatDate(exec.completedAt)}</span>}
          icon={Clock}
          tone={exec.status === 'COMPLETED' ? 'success' : 'neutral'}
        />
        <StatCard
          label="Duration"
          value={exec.durationMs ? `${exec.durationMs.toLocaleString()} ms` : '—'}
          icon={Clock}
          tone="primary"
        />
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Code className="h-4 w-4" />
            SQL executed
          </CardTitle>
        </CardHeader>
        <CardContent>
          <pre className="overflow-x-auto whitespace-pre-wrap rounded-lg border border-border/60 bg-muted/40 px-4 py-3 font-mono text-xs">
            {exec.sqlExecuted}
          </pre>
        </CardContent>
      </Card>

      {exec.approvalNote && (
        <Card>
          <CardHeader>
            <CardTitle>Approval note</CardTitle>
            <CardDescription>Captured at scheduling time for audit.</CardDescription>
          </CardHeader>
          <CardContent>
            <pre className="whitespace-pre-wrap rounded-lg bg-muted/40 p-3 text-sm">
              {exec.approvalNote}
            </pre>
          </CardContent>
        </Card>
      )}

      {exec.errorMessage && (
        <Card className="border-destructive/30 bg-destructive/5">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-destructive">
              <AlertTriangle className="h-4 w-4" />
              Execution error
            </CardTitle>
          </CardHeader>
          <CardContent>
            <pre className="overflow-x-auto whitespace-pre-wrap rounded-lg bg-card p-3 text-xs">
              {exec.errorMessage}
            </pre>
          </CardContent>
        </Card>
      )}

      {exec.executionLog && (
        <Card>
          <CardHeader>
            <CardTitle>Execution log</CardTitle>
            <CardDescription>EXPLAIN plan and DB return value.</CardDescription>
          </CardHeader>
          <CardContent>
            <pre className="overflow-x-auto whitespace-pre-wrap rounded-lg border border-border/60 bg-muted/40 px-4 py-3 font-mono text-xs">
              {JSON.stringify(exec.executionLog, null, 2)}
            </pre>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

import Link from 'next/link';
import {
  Activity,
  ArrowRight,
  CheckCircle2,
  Database,
  GitBranch,
  PauseCircle,
  PlayCircle,
  Plus,
  RotateCcw,
  Sparkles,
  XCircle,
  type LucideIcon,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { StatCard } from '@/components/ui/stat-card';
import { ScanStatusBadge } from '@/components/scan-status-badge';
import {
  listQueryExecutions,
  listRepositories,
  listScans,
  type QueryExecutionStatus,
} from '@/lib/api-client';
import { formatDate, shortSha } from '@/lib/utils';

export const dynamic = 'force-dynamic';

export default async function DashboardPage() {
  const [repos, scans, executions] = await Promise.all([
    listRepositories().catch(() => ({ items: [], total: 0 })),
    listScans().catch(() => ({ items: [], total: 0 })),
    listQueryExecutions().catch(() => ({ items: [], total: 0 })),
  ]);

  const completedScans = scans.items.filter((s) => s.status === 'COMPLETED').length;
  const failedScans = scans.items.filter((s) => s.status === 'FAILED').length;
  const activeScans = scans.items.filter(
    (s) => s.status === 'QUEUED' || s.status === 'CLONING' || s.status === 'SCANNING' || s.status === 'PARSING',
  ).length;
  const completedExecutions = executions.items.filter((e) => e.status === 'COMPLETED').length;
  const failedExecutions = executions.items.filter((e) => e.status === 'FAILED').length;

  return (
    <div className="space-y-6">
      {/* Welcome */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-3xl font-semibold tracking-tight">Welcome back 👋</h1>
          <p className="text-sm text-muted-foreground">
            Monitor schema health, run safe migrations, and validate queries before they hit production.
          </p>
        </div>
        <div className="flex gap-2">
          <Link
            href="/scans"
            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent"
          >
            <Activity className="h-4 w-4" /> View scans
          </Link>
          <Link
            href="/query-analyzer"
            className="inline-flex items-center gap-1.5 rounded-lg gradient-primary px-3 py-2 text-sm font-medium text-white shadow-sm transition-all hover:shadow-elevated hover:brightness-110"
          >
            <Sparkles className="h-4 w-4" /> Open Query Analyzer
          </Link>
        </div>
      </div>

      {/* Stat row */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Repositories"
          value={repos.total}
          hint="Onboarded GitHub repos"
          icon={GitBranch}
          tone="primary"
        />
        <StatCard
          label="Total scans"
          value={scans.items.length}
          hint={`${completedScans} completed · ${failedScans} failed`}
          icon={Activity}
          tone="success"
        />
        <StatCard
          label="In progress"
          value={activeScans}
          hint="Scans currently running"
          icon={PlayCircle}
          tone={activeScans > 0 ? 'warning' : 'neutral'}
        />
        <StatCard
          label="Query executions"
          value={executions.items.length}
          hint={`${completedExecutions} completed · ${failedExecutions} failed`}
          icon={Sparkles}
          tone="primary"
        />
      </div>

      {/* Main grid */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
        {/* Recent scans */}
        <Card className="xl:col-span-2">
          <CardHeader className="flex-row items-center justify-between space-y-0">
            <div className="space-y-1">
              <CardTitle>Recent scans</CardTitle>
              <CardDescription>Latest scans across all repositories</CardDescription>
            </div>
            <Link
              href="/scans"
              className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
            >
              View all <ArrowRight className="h-3 w-3" />
            </Link>
          </CardHeader>
          <CardContent>
            {scans.items.length === 0 ? (
              <EmptyState
                icon={Activity}
                title="No scans yet"
                description="Onboard a repository and trigger your first scan."
                actionLabel="Onboard repository"
                actionHref="/repositories/new"
              />
            ) : (
              <ul className="divide-y divide-border/70">
                {scans.items.slice(0, 3).map((s) => (
                  <li key={s.id}>
                    <Link
                      href={`/scans/${s.id}`}
                      className="group flex items-center gap-3 rounded-lg px-2 py-2.5 transition-colors hover:bg-accent/60"
                    >
                      <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary/10 text-primary transition-colors group-hover:bg-primary group-hover:text-primary-foreground">
                        <Activity className="h-4 w-4" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <ScanStatusBadge status={s.status} />
                          <span className="text-sm font-medium">{s.branch}</span>
                          <code className="rounded bg-muted px-1 py-0.5 font-mono text-[10px]">
                            {shortSha(s.commitSha)}
                          </code>
                        </div>
                        <div className="mt-0.5 truncate text-xs text-muted-foreground">
                          {formatDate(s.completedAt ?? s.startedAt ?? s.createdAt)} · {s.trigger}
                        </div>
                      </div>
                      <span className="icon-button opacity-0 transition-opacity group-hover:opacity-100">
                        <ArrowRight className="h-3.5 w-3.5" />
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        {/* Repositories side */}
        <Card>
          <CardHeader className="flex-row items-center justify-between space-y-0">
            <div className="space-y-1">
              <CardTitle>Repositories</CardTitle>
              <CardDescription>Connected repos</CardDescription>
            </div>
            <Link
              href="/repositories"
              className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
            >
              All <ArrowRight className="h-3 w-3" />
            </Link>
          </CardHeader>
          <CardContent>
            {repos.items.length === 0 ? (
              <EmptyState
                icon={GitBranch}
                title="No repos connected"
                description="Connect a GitHub repository to start scanning."
                actionLabel="Connect repo"
                actionHref="/repositories/new"
              />
            ) : (
              <ul className="space-y-2">
                {repos.items.slice(0, 3).map((r) => (
                  <li key={r.id}>
                    <Link
                      href={`/repositories/${r.id}`}
                      className="flex items-center gap-3 rounded-lg border border-transparent px-2 py-2 transition-colors hover:border-border hover:bg-accent/40"
                    >
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-accent text-accent-foreground">
                        <GitBranch className="h-4 w-4" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-medium">{r.fullName}</div>
                        <div className="truncate text-xs text-muted-foreground">
                          {r.defaultBranch ?? 'main'}
                        </div>
                      </div>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        {/* Recent executions */}
        <Card className="xl:col-span-3">
          <CardHeader className="flex-row items-center justify-between space-y-0">
            <div className="space-y-1">
              <CardTitle>Query Analyzer activity</CardTitle>
              <CardDescription>Latest executions across target databases</CardDescription>
            </div>
            <Link
              href="/query-analyzer/executions"
              className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
            >
              View all <ArrowRight className="h-3 w-3" />
            </Link>
          </CardHeader>
          <CardContent>
            {executions.items.length === 0 ? (
              <EmptyState
                icon={Sparkles}
                title="No executions yet"
                description="Analyze a query and execute it from the Query Analyzer."
                actionLabel="Open Query Analyzer"
                actionHref="/query-analyzer"
              />
            ) : (
              <div className="grid grid-cols-1 gap-2 md:grid-cols-2 lg:grid-cols-3">
                {executions.items.slice(0, 6).map((e) => (
                  <Link
                    key={e.id}
                    href={`/query-analyzer/executions/${e.id}`}
                    className="group rounded-lg border border-border/70 bg-card p-3 transition-all hover:border-primary/40 hover:shadow-soft"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <ExecutionStatusIcon status={e.status} />
                      <span className="font-mono text-[10px] text-muted-foreground">
                        {e.id.substring(0, 8)}
                      </span>
                    </div>
                    <div className="mt-2 line-clamp-2 text-xs leading-snug text-foreground/80">
                      {/* SQL preview is in the detail view; show id + relative time here */}
                      {e.assessment?.targetDb?.label
                        ? `${e.assessment.targetDb.label} · ${e.assessment.riskLevel ?? '—'}`
                        : 'Execution'}
                    </div>
                    <div className="mt-2 text-[11px] text-muted-foreground">
                      {formatDate(e.completedAt ?? e.startedAt ?? e.scheduledAt ?? e.createdAt)}
                    </div>
                  </Link>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

function EmptyState({
  icon: Icon,
  title,
  description,
  actionLabel,
  actionHref,
}: {
  icon: LucideIcon;
  title: string;
  description: string;
  actionLabel?: string;
  actionHref?: string;
}) {
  return (
    <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-border/70 px-4 py-10 text-center">
      <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-accent text-accent-foreground">
        <Icon className="h-5 w-5" />
      </div>
      <div className="text-sm font-medium">{title}</div>
      <p className="mt-1 max-w-xs text-xs text-muted-foreground">{description}</p>
      {actionLabel && actionHref && (
        <Link
          href={actionHref}
          className="mt-4 inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-medium transition-colors hover:bg-accent"
        >
          <Plus className="h-3 w-3" /> {actionLabel}
        </Link>
      )}
    </div>
  );
}

function ExecutionStatusIcon({ status }: { status: QueryExecutionStatus }) {
  switch (status) {
    case 'COMPLETED':
      return (
        <Badge variant="success">
          <CheckCircle2 className="h-3 w-3" />
          Completed
        </Badge>
      );
    case 'FAILED':
      return (
        <Badge variant="destructive">
          <XCircle className="h-3 w-3" />
          Failed
        </Badge>
      );
    case 'RUNNING':
      return (
        <Badge variant="warning">
          <PlayCircle className="h-3 w-3" />
          Running
        </Badge>
      );
    case 'PAUSED_FOR_LOAD':
      return (
        <Badge variant="warning">
          <PauseCircle className="h-3 w-3" />
          Paused for load
        </Badge>
      );
    case 'PAUSED_FOR_WINDOW':
      return (
        <Badge variant="warning">
          <PauseCircle className="h-3 w-3" />
          Paused for window
        </Badge>
      );
    case 'RESCHEDULED':
      return (
        <Badge variant="outline">
          <RotateCcw className="h-3 w-3" />
          Rescheduled
        </Badge>
      );
    case 'CANCELLED':
      return <Badge variant="secondary">Cancelled</Badge>;
    default:
      return <Badge variant="outline">Queued</Badge>;
  }
}

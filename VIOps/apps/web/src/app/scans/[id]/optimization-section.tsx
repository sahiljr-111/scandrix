'use client';

import { useEffect, useMemo, useState } from 'react';
import { Activity, Database, Gauge, Search, Zap, X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { AiInsight } from '@/components/ai-insight';
import { SeverityChipGroup } from '@/components/severity-chip-group';
import { SEVERITY_INLINE } from '@/components/severity-tokens';
import { cn } from '@/lib/utils';
import {
  getOptimizationReport,
  listOptimizationReports,
  type OptimizationFindingItem,
  type OptimizationReportDetail,
  type OptimizationReportSummary,
  type OptimizationSeverity,
} from '@/lib/api-client';
import { formatDate } from '@/lib/utils';

const ALL: OptimizationSeverity[] = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO'];
const PAGE_SIZE = 20;

export function OptimizationSection({ scanId }: { scanId: string }) {
  const [reports, setReports] = useState<OptimizationReportSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedReportId, setSelectedReportId] = useState<string | null>(null);

  // Poll until settled (every report exists AND is terminal) or 3-minute cap.
  // Old version only polled while existing reports were QUEUED/RUNNING, which
  // never fired on a fresh scan because the worker creates the report AFTER
  // the scan completes (so reports.length was 0 at mount time).
  useEffect(() => {
    let cancelled = false;
    let polls = 0;
    const MAX_POLLS = 60;

    async function fetchOnce(isFollowUp = false): Promise<boolean> {
      if (cancelled) return false;
      try {
        const data = await listOptimizationReports(scanId);
        if (cancelled) return false;
        setReports(data.items);
        setSelectedReportId((prev) => prev ?? data.items[0]?.id ?? null);
        return (
          data.items.length > 0 &&
          data.items.every((r) => r.status === 'COMPLETED' || r.status === 'FAILED')
        );
      } catch {
        return false;
      } finally {
        if (!isFollowUp && !cancelled) setLoading(false);
      }
    }

    void fetchOnce(false);
    const id = setInterval(async () => {
      if (cancelled) return;
      polls += 1;
      const done = await fetchOnce(true);
      if (done || polls >= MAX_POLLS) clearInterval(id);
    }, 3000);

    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [scanId]);

  if (loading) {
    return (
      <Card>
        <CardContent className="p-6 text-sm text-muted-foreground">Loading optimization reports…</CardContent>
      </Card>
    );
  }

  if (reports.length === 0) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Gauge className="h-4 w-4" /> Optimization
          </CardTitle>
          <CardDescription>
            No optimization report for this scan. Add a target database to the repository to enable
            the index advisor and schema optimizer.
          </CardDescription>
        </CardHeader>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <h3 className="text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
          Target databases
        </h3>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {reports.map((r) => (
            <OptTargetCard
              key={r.id}
              active={r.id === selectedReportId}
              onClick={() => setSelectedReportId(r.id)}
              report={r}
            />
          ))}
        </div>
      </div>

      {selectedReportId && <OptimizationDetailCard reportId={selectedReportId} />}
    </div>
  );
}

function OptTargetCard({
  report,
  active,
  onClick,
}: {
  report: OptimizationReportSummary;
  active: boolean;
  onClick: () => void;
}) {
  const health = report.healthScore;
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        'group relative flex w-full flex-col gap-3 rounded-xl border bg-card p-4 text-left transition-all',
        active
          ? 'border-primary shadow-soft ring-2 ring-primary/15'
          : 'border-border hover:border-primary/30 hover:shadow-soft',
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <div
            className={cn(
              'flex h-10 w-10 shrink-0 items-center justify-center rounded-xl transition-all',
              active ? 'bg-primary text-primary-foreground shadow-sm' : 'bg-primary/10 text-primary',
            )}
          >
            <Gauge className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="truncate text-sm font-semibold">{report.targetDb.label}</div>
            <code className="block truncate font-mono text-[11px] text-muted-foreground">
              {report.targetDb.databaseName}
            </code>
          </div>
        </div>
        <ReportStatusBadge status={report.status} />
      </div>

      <div className="space-y-1.5">
        <div className="flex items-baseline justify-between gap-2">
          <div className="flex items-baseline gap-1.5">
            <span
              className={cn(
                'text-2xl font-semibold tracking-tight',
                health !== null ? scoreColor(health) : 'text-muted-foreground',
              )}
            >
              {health ?? '—'}
            </span>
            <span className="text-xs text-muted-foreground">health score</span>
          </div>
          <span className="text-[10px] font-medium text-muted-foreground">
            {report.findingsTotal} finding{report.findingsTotal === 1 ? '' : 's'}
          </span>
        </div>
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
          <div
            className={cn('h-full rounded-full transition-all', barColor(health))}
            style={{ width: `${health ?? 0}%` }}
          />
        </div>
      </div>
    </button>
  );
}

function OptimizationDetailCard({ reportId }: { reportId: string }) {
  const [detail, setDetail] = useState<OptimizationReportDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<'INDEX' | 'SCHEMA'>('INDEX');
  const [severities, setSeverities] = useState<OptimizationSeverity[]>([
    'CRITICAL',
    'HIGH',
    'MEDIUM',
    'LOW',
    'INFO',
  ]);
  const [search, setSearch] = useState('');
  const [tableFilter, setTableFilter] = useState<string | null>(null);
  const [visibleTables, setVisibleTables] = useState(8);

  async function load() {
    setLoading(true);
    try {
      const d = await getOptimizationReport(reportId, {
        severities,
        area: tab,
        ...(tableFilter ? { tableName: tableFilter } : {}),
      });
      setDetail(d);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
    setVisibleTables(8);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reportId, tab, severities.join(','), tableFilter]);

  function toggle(s: OptimizationSeverity) {
    setSeverities((prev) => (prev.includes(s) ? prev.filter((x) => x !== s) : [...prev, s]));
  }

  const groupedByTable = useMemo(() => {
    if (!detail) return new Map<string, OptimizationFindingItem[]>();
    const m = new Map<string, OptimizationFindingItem[]>();
    const q = search.trim().toLowerCase();
    for (const f of detail.findings) {
      if (q) {
        const hay = `${f.message} ${f.recommendation} ${f.category} ${f.tableName ?? ''} ${f.columnName ?? ''}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      const key = f.tableName ?? '(no table)';
      const list = m.get(key) ?? [];
      list.push(f);
      m.set(key, list);
    }
    return m;
  }, [detail, search]);

  if (loading && !detail) {
    return (
      <Card>
        <CardContent className="p-6 text-sm text-muted-foreground">Loading report…</CardContent>
      </Card>
    );
  }
  if (!detail) return null;

  const tableEntries = Array.from(groupedByTable.entries());
  const visibleEntries = tableEntries.slice(0, visibleTables);
  const hasMore = tableEntries.length > visibleTables;

  return (
    <Card>
      <CardHeader className="space-y-4">
        <div className="space-y-1">
          <CardTitle className="flex items-center gap-2">
            <Gauge className="h-4 w-4 text-primary" />
            {detail.targetDb.label} optimization
          </CardTitle>
          <CardDescription>
            vs <code className="rounded bg-muted px-1 py-0.5 text-[11px]">{detail.targetDb.databaseName}</code>
            {' · '}
            {detail.findingsTotal} finding(s) across {detail.queryCallSites} observed query call
            site(s). Completed {formatDate(detail.completedAt)}.
          </CardDescription>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <ScoreTile label="Health" score={detail.healthScore} icon={Activity} />
          <ScoreTile label="Indexing" score={detail.indexingScore} icon={Zap} />
          <ScoreTile label="Schema" score={detail.optimizationScore} icon={Database} />
        </div>

        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex h-10 rounded-lg border border-border bg-card p-1">
              <AreaTab active={tab === 'INDEX'} onClick={() => setTab('INDEX')}>
                <Zap className="h-3 w-3" /> Index advisor
                <span className="opacity-70">
                  {detail.byArea ? `(${detail.byArea.INDEX ?? 0})` : ''}
                </span>
              </AreaTab>
              <AreaTab active={tab === 'SCHEMA'} onClick={() => setTab('SCHEMA')}>
                <Database className="h-3 w-3" /> Schema
                <span className="opacity-70">
                  {detail.byArea ? `(${detail.byArea.SCHEMA ?? 0})` : ''}
                </span>
              </AreaTab>
            </div>

            <div className="relative min-w-[220px] flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search findings…"
                className="h-10 pl-10 pr-3"
              />
            </div>

            {tableFilter && (
              <button
                onClick={() => setTableFilter(null)}
                className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-primary/30 bg-primary/5 px-3 text-xs font-medium text-primary transition-colors hover:bg-primary/10"
              >
                <span>table: {tableFilter}</span>
                <X className="h-3 w-3" />
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
              Filter by severity
            </span>
            <SeverityChipGroup
              counts={detail.bySeverity}
              selected={severities}
              onToggle={toggle}
            />
          </div>
        </div>
      </CardHeader>

      <CardContent className="space-y-3">
        {tableEntries.length === 0 ? (
          <div className="rounded-lg border border-success/40 bg-success/5 px-4 py-3 text-sm text-success">
            No {tab.toLowerCase()} findings match the current filters.
          </div>
        ) : (
          <>
            {visibleEntries.map(([table, findings]) => (
              <FindingTable
                key={table}
                table={table}
                findings={findings}
                onTableClick={() => setTableFilter(table === tableFilter ? null : table)}
              />
            ))}
            {hasMore && (
              <button
                type="button"
                onClick={() => setVisibleTables((n) => n + 12)}
                className="w-full rounded-xl border border-dashed border-border bg-card px-4 py-3 text-sm font-medium text-muted-foreground transition-colors hover:bg-accent/40 hover:text-foreground"
              >
                Show {Math.min(12, tableEntries.length - visibleTables)} more (
                {tableEntries.length - visibleTables} remaining)
              </button>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

function FindingTable({
  table,
  findings,
  onTableClick,
}: {
  table: string;
  findings: OptimizationFindingItem[];
  onTableClick: () => void;
}) {
  return (
    <div className="overflow-hidden rounded-xl border border-border/70 bg-card transition-shadow hover:shadow-soft">
      <button
        type="button"
        onClick={onTableClick}
        className="flex w-full items-center justify-between gap-3 border-b border-border/60 bg-muted/30 px-4 py-2.5 text-left transition-colors hover:bg-muted/50"
      >
        <div className="flex items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-md bg-primary/10 text-primary">
            <Database className="h-3.5 w-3.5" />
          </div>
          <span className="font-mono text-sm font-semibold">{table}</span>
          <Badge variant="outline">{findings.length}</Badge>
        </div>
      </button>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="w-24">Severity</TableHead>
            <TableHead className="w-44">Category</TableHead>
            <TableHead>Finding</TableHead>
            <TableHead className="w-[35%]">Recommendation</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {findings.slice(0, PAGE_SIZE).map((f) => (
            <FindingRow key={f.id} finding={f} />
          ))}
        </TableBody>
      </Table>
      {findings.length > PAGE_SIZE && (
        <div className="border-t border-border/60 bg-muted/20 px-4 py-2 text-xs text-muted-foreground">
          Showing first {PAGE_SIZE} of {findings.length} findings — narrow filters to see more.
        </div>
      )}
    </div>
  );
}

function FindingRow({ finding }: { finding: OptimizationFindingItem }) {
  return (
    <TableRow>
      <TableCell>
        <SeverityPill severity={finding.severity} />
      </TableCell>
      <TableCell>
        <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px]">
          {finding.category}
        </code>
      </TableCell>
      <TableCell>
        <div className="text-sm">{finding.message}</div>
        {(finding.columnName || finding.indexName || finding.columns) && (
          <div className="mt-1 flex flex-wrap items-center gap-1 text-[11px] text-muted-foreground">
            {finding.columnName && (
              <span className="rounded bg-muted px-1.5 py-0.5 font-mono">
                col: {finding.columnName}
              </span>
            )}
            {finding.indexName && (
              <span className="rounded bg-muted px-1.5 py-0.5 font-mono">
                idx: {finding.indexName}
              </span>
            )}
            {finding.columns && (
              <span className="rounded bg-muted px-1.5 py-0.5 font-mono">
                cols: ({finding.columns.join(', ')})
              </span>
            )}
          </div>
        )}
        {finding.suggestedSql && (
          <pre className="mt-2 overflow-x-auto whitespace-pre-wrap rounded-lg border border-border/60 bg-muted/30 px-3 py-2 font-mono text-xs">
            {finding.suggestedSql}
          </pre>
        )}
      </TableCell>
      <TableCell className="text-sm text-muted-foreground">
        <div>{finding.recommendation}</div>
        <AiInsight kind="OPTIMIZATION" findingId={finding.id} />
      </TableCell>
    </TableRow>
  );
}

function ScoreTile({
  label,
  score,
  icon: Icon,
}: {
  label: string;
  score: number | null;
  icon: typeof Activity;
}) {
  const display = score ?? '—';
  const color = score !== null ? scoreColor(score) : 'text-muted-foreground';
  return (
    <div className="rounded-xl border border-border/70 bg-card p-3.5">
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Icon className="h-3 w-3" /> {label}
      </div>
      <div className={cn('mt-1 text-2xl font-semibold tracking-tight', color)}>{display}</div>
      <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-muted">
        <div
          className={cn('h-full rounded-full transition-all', barColor(score))}
          style={{ width: `${score ?? 0}%` }}
        />
      </div>
    </div>
  );
}

function ReportStatusBadge({ status }: { status: OptimizationReportSummary['status'] }) {
  switch (status) {
    case 'COMPLETED':
      return <Badge variant="success">Completed</Badge>;
    case 'RUNNING':
      return <Badge variant="warning">Running</Badge>;
    case 'QUEUED':
      return <Badge variant="secondary">Queued</Badge>;
    case 'FAILED':
      return <Badge variant="destructive">Failed</Badge>;
  }
}

function SeverityPill({ severity }: { severity: OptimizationSeverity }) {
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wider',
        SEVERITY_INLINE[severity],
      )}
    >
      {severity}
    </span>
  );
}

function scoreColor(s: number): string {
  if (s >= 80) return 'text-success';
  if (s >= 60) return 'text-amber-600 dark:text-amber-300';
  return 'text-destructive';
}

function barColor(s: number | null): string {
  if (s === null) return 'bg-muted-foreground/30';
  if (s >= 80) return 'bg-success';
  if (s >= 60) return 'bg-warning';
  return 'bg-destructive';
}

function AreaTab({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors',
        active
          ? 'bg-primary text-primary-foreground shadow-sm'
          : 'text-muted-foreground hover:bg-accent hover:text-foreground',
      )}
    >
      {children}
    </button>
  );
}

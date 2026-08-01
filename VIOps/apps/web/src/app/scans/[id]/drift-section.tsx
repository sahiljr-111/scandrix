'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Database, RefreshCw, Search, X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { SeverityBadge } from '@/components/severity-badge';
import { AiInsight } from '@/components/ai-insight';
import { SeverityChipGroup } from '@/components/severity-chip-group';
import { SeverityStackBar } from '@/components/severity-stack-bar';
import { SEVERITY_DOT, SEVERITY_INLINE } from '@/components/severity-tokens';
import { cn } from '@/lib/utils';
import {
  getDriftReport,
  listDriftReports,
  type DriftFindingItem,
  type DriftReportDetail,
  type DriftReportSummary,
  type DriftSeverity,
} from '@/lib/api-client';
import { formatDate } from '@/lib/utils';

const ALL: DriftSeverity[] = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO'];
const PAGE_SIZE = 20;

export function DriftSection({ scanId }: { scanId: string }) {
  const router = useRouter();
  const [reports, setReports] = useState<DriftReportSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedReportId, setSelectedReportId] = useState<string | null>(null);

  // Poll continuously until the drift report has settled — i.e., at least
  // one report exists and every report is in a terminal state. The previous
  // version only polled while existing reports were in-flight, which broke
  // when the report didn't exist yet (post-completion case, where the worker
  // creates the report AFTER the scan flips to COMPLETED → page-level
  // auto-refresh has stopped). 3-minute safety cap so the polling can't
  // loop forever on scans with zero attached DBs.
  useEffect(() => {
    let cancelled = false;
    let polls = 0;
    const MAX_POLLS = 60;

    async function fetchOnce(isFollowUp = false): Promise<boolean> {
      if (cancelled) return false;
      try {
        const data = await listDriftReports(scanId);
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
        <CardContent className="p-6 text-sm text-muted-foreground">Loading drift reports…</CardContent>
      </Card>
    );
  }

  if (reports.length === 0) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Database className="h-4 w-4" /> Drift detection
          </CardTitle>
          <CardDescription>
            No drift reports for this scan. Onboard a target database on the repository to enable
            automatic drift detection on every scan.
          </CardDescription>
        </CardHeader>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      {/* Target DB switcher — card grid; each card shows total + stack bar */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
            Target databases
          </h3>
          <button
            type="button"
            onClick={() => router.refresh()}
            className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <RefreshCw className="h-3 w-3" /> Refresh
          </button>
        </div>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {reports.map((r) => (
            <TargetCard
              key={r.id}
              active={r.id === selectedReportId}
              onClick={() => setSelectedReportId(r.id)}
              report={r}
            />
          ))}
        </div>
      </div>

      {selectedReportId && <DriftReportDetailCard reportId={selectedReportId} />}
    </div>
  );
}

function TargetCard({
  report,
  active,
  onClick,
}: {
  report: DriftReportSummary;
  active: boolean;
  onClick: () => void;
}) {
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
            <Database className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="truncate text-sm font-semibold">
              {report.databases.length === 1
                ? report.databases[0]!.label
                : `${report.databases.length} databases`}
            </div>
            <code className="block truncate font-mono text-[11px] text-muted-foreground">
              {report.databases.map((d) => d.databaseName).join(', ') || '—'}
            </code>
          </div>
        </div>
        <DriftStatusBadge status={report.status} />
      </div>
      <SeverityStackBar
        counts={report.bySeverity ?? {}}
        showTotal
        totalLabel="findings"
      />
    </button>
  );
}

function DriftStatusBadge({ status }: { status: DriftReportSummary['status'] }) {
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

function SeverityCountsInline({
  counts,
  compact = false,
}: {
  counts: Record<DriftSeverity, number>;
  compact?: boolean;
}) {
  return (
    <span className={cn('inline-flex flex-wrap items-center gap-1', compact ? 'text-[10px]' : 'text-xs')}>
      {ALL.filter((s) => (counts[s] ?? 0) > 0).map((s) => (
        <span
          key={s}
          className={cn(
            'inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 font-semibold uppercase tracking-wider',
            SEVERITY_INLINE[s],
          )}
        >
          <span className={cn('h-1.5 w-1.5 rounded-full', SEVERITY_DOT[s])} />
          {s}:{counts[s]}
        </span>
      ))}
    </span>
  );
}

function DriftReportDetailCard({ reportId }: { reportId: string }) {
  const [detail, setDetail] = useState<DriftReportDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [selectedSeverities, setSelectedSeverities] = useState<DriftSeverity[]>([
    'CRITICAL',
    'HIGH',
    'MEDIUM',
  ]);
  const [search, setSearch] = useState('');
  const [tableFilter, setTableFilter] = useState<string | null>(null);
  const [expandedTables, setExpandedTables] = useState<Set<string>>(new Set());
  const [visibleTables, setVisibleTables] = useState(8);

  async function load() {
    setLoading(true);
    try {
      const d = await getDriftReport(reportId, {
        severities: selectedSeverities,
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
    setExpandedTables(new Set());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reportId, selectedSeverities.join(','), tableFilter]);

  function toggleSeverity(s: DriftSeverity) {
    setSelectedSeverities((prev) =>
      prev.includes(s) ? prev.filter((x) => x !== s) : [...prev, s],
    );
  }

  function toggleTable(name: string) {
    setExpandedTables((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  }

  const groupedByTable = useMemo(() => {
    if (!detail) return new Map<string, DriftFindingItem[]>();
    const map = new Map<string, DriftFindingItem[]>();
    const q = search.trim().toLowerCase();
    for (const f of detail.findings) {
      if (q) {
        const hay = `${f.message} ${f.recommendation} ${f.category} ${f.tableName ?? ''} ${f.columnName ?? ''}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      const key = f.tableName ?? '(no table)';
      const list = map.get(key) ?? [];
      list.push(f);
      map.set(key, list);
    }
    return map;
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
            <Database className="h-4 w-4 text-primary" />
            Drift detection
          </CardTitle>
          <CardDescription>
            Presence-based across{' '}
            <strong className="text-foreground">{detail.databasesCovered}</strong> attached
            database{detail.databasesCovered === 1 ? '' : 's'}:{' '}
            {detail.databases.map((d) => (
              <code key={d.id} className="mr-1 rounded bg-muted px-1 py-0.5 text-[11px]">
                {d.label}
              </code>
            ))}
            {' · '}
            <span>
              {detail.findingsTotal} finding(s). Completed {formatDate(detail.completedAt)}.
            </span>
          </CardDescription>
        </div>

        <div className="space-y-3">
          {/* Row 1 — search + chip-style active table filter */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[260px] flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search findings by table, column, message…"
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

          {/* Row 2 — severity multi-select */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
              Filter by severity
            </span>
            <SeverityChipGroup
              counts={detail.bySeverity}
              selected={selectedSeverities}
              onToggle={toggleSeverity}
            />
          </div>
        </div>
      </CardHeader>

      <CardContent className="space-y-3">
        {tableEntries.length === 0 ? (
          <div className="rounded-lg border border-success/40 bg-success/5 px-4 py-3 text-sm text-success">
            No drift findings match the current filters.
          </div>
        ) : (
          <>
            {visibleEntries.map(([table, findings]) => {
              const isOpen = expandedTables.has(table) || tableEntries.length <= 4;
              return (
                <div
                  key={table}
                  className="overflow-hidden rounded-xl border border-border/70 bg-card transition-shadow hover:shadow-soft"
                >
                  <button
                    type="button"
                    onClick={() => toggleTable(table)}
                    className="flex w-full items-center justify-between gap-3 border-b border-border/60 bg-muted/30 px-4 py-2.5 text-left transition-colors hover:bg-muted/50"
                  >
                    <div className="flex items-center gap-2">
                      <div className="flex h-7 w-7 items-center justify-center rounded-md bg-primary/10 text-primary">
                        <Database className="h-3.5 w-3.5" />
                      </div>
                      <span className="font-mono text-sm font-semibold">{table}</span>
                      <Badge variant="outline">{findings.length}</Badge>
                    </div>
                    <div className="flex items-center gap-2">
                      <SeverityRollup findings={findings} />
                      <span
                        className={cn(
                          'text-xs text-muted-foreground transition-transform',
                          isOpen && 'rotate-180',
                        )}
                      >
                        ▾
                      </span>
                    </div>
                  </button>
                  {isOpen && (
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead className="w-24">Severity</TableHead>
                          <TableHead className="w-48">Category</TableHead>
                          <TableHead>Finding</TableHead>
                          <TableHead className="w-[35%]">Recommendation</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {findings.slice(0, PAGE_SIZE).map((f) => (
                          <TableRow key={f.id}>
                            <TableCell>
                              <SeverityBadge severity={f.severity} />
                            </TableCell>
                            <TableCell>
                              <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px]">
                                {f.category}
                              </code>
                            </TableCell>
                            <TableCell>
                              <div className="text-sm">{f.message}</div>
                              {(f.columnName || f.indexName || f.modelName) && (
                                <div className="mt-1 flex flex-wrap items-center gap-1 text-[11px] text-muted-foreground">
                                  {f.modelName && (
                                    <span className="rounded bg-muted px-1.5 py-0.5 font-mono">
                                      {f.modelName}
                                    </span>
                                  )}
                                  {f.columnName && (
                                    <span className="rounded bg-muted px-1.5 py-0.5 font-mono">
                                      col: {f.columnName}
                                    </span>
                                  )}
                                  {f.indexName && (
                                    <span className="rounded bg-muted px-1.5 py-0.5 font-mono">
                                      idx: {f.indexName}
                                    </span>
                                  )}
                                </div>
                              )}
                            </TableCell>
                            <TableCell className="text-sm text-muted-foreground">
                              <div>{f.recommendation}</div>
                              <AiInsight kind="DRIFT" findingId={f.id} />
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  )}
                  {findings.length > PAGE_SIZE && isOpen && (
                    <div className="border-t border-border/60 bg-muted/20 px-4 py-2 text-xs text-muted-foreground">
                      Showing first {PAGE_SIZE} of {findings.length} findings — narrow filters to
                      see more.
                    </div>
                  )}
                </div>
              );
            })}
            {hasMore && (
              <button
                type="button"
                onClick={() => setVisibleTables((n) => n + 12)}
                className="w-full rounded-xl border border-dashed border-border bg-card px-4 py-3 text-sm font-medium text-muted-foreground transition-colors hover:bg-accent/40 hover:text-foreground"
              >
                Show {Math.min(12, tableEntries.length - visibleTables)} more tables (
                {tableEntries.length - visibleTables} remaining)
              </button>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

function SeverityRollup({ findings }: { findings: DriftFindingItem[] }) {
  const counts: Record<DriftSeverity, number> = {
    CRITICAL: 0,
    HIGH: 0,
    MEDIUM: 0,
    LOW: 0,
    INFO: 0,
  };
  for (const f of findings) counts[f.severity]++;
  return <SeverityCountsInline counts={counts} compact />;
}


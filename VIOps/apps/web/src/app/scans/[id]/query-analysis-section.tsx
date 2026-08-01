'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, FileCode, Search, Shield, X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { AiInsight } from '@/components/ai-insight';
import { SeverityChipGroup } from '@/components/severity-chip-group';
import { SEVERITY_DOT, SEVERITY_INLINE } from '@/components/severity-tokens';
import { cn } from '@/lib/utils';
import {
  getQueryAnalysis,
  listQueryAnalysisFiles,
  type QueryAnalysisDetail,
  type QueryFindingItem,
  type QueryFindingSeverity,
} from '@/lib/api-client';
import { formatDate } from '@/lib/utils';

const ALL_SEVERITIES: QueryFindingSeverity[] = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO'];
const SECURITY_CATEGORIES = new Set([
  'SQL_INJECTION',
  'RAW_QUERY_DYNAMIC_INPUT',
  'DESTRUCTIVE_MISSING_WHERE',
]);
const PAGE_SIZE = 20;

export function QueryAnalysisSection({ scanId }: { scanId: string }) {
  const [detail, setDetail] = useState<QueryAnalysisDetail | null>(null);
  const [files, setFiles] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [selectedSeverities, setSelectedSeverities] = useState<QueryFindingSeverity[]>([
    'CRITICAL',
    'HIGH',
    'MEDIUM',
  ]);
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [tab, setTab] = useState<'all' | 'security' | 'performance'>('all');
  const [search, setSearch] = useState('');
  const [visibleFiles, setVisibleFiles] = useState(8);

  async function load() {
    setLoading(true);
    try {
      const [d, f] = await Promise.all([
        getQueryAnalysis(scanId, {
          severities: selectedSeverities,
          ...(selectedFile ? { filePath: selectedFile } : {}),
        }),
        listQueryAnalysisFiles(scanId),
      ]);
      setDetail(d);
      setFiles(f.items);
      setNotFound(false);
    } catch (err) {
      if (err instanceof Error && /API 404/.test(err.message)) {
        setNotFound(true);
      } else {
        setNotFound(false);
      }
      setDetail(null);
    } finally {
      setLoading(false);
    }
  }

  // Polling guards: stops when the analysis is settled (detail exists AND
  // status is COMPLETED/FAILED), or after 3 minutes. The earlier version
  // only polled while `detail` was QUEUED/RUNNING — but the worker creates
  // the analysis row AFTER the scan completes, so on a fresh scan `detail`
  // was null at first and the interval never re-fetched.
  const settledRef = useRef(false);
  useEffect(() => {
    let cancelled = false;
    let polls = 0;
    const MAX_POLLS = 60;
    settledRef.current = false;
    setVisibleFiles(8);

    async function tick(isFollowUp: boolean) {
      if (cancelled) return;
      await load();
      if (cancelled) return;
      const d = detailRef.current;
      if (d && (d.status === 'COMPLETED' || d.status === 'FAILED')) {
        settledRef.current = true;
      }
      if (!isFollowUp) return;
      polls += 1;
      if (settledRef.current || polls >= MAX_POLLS) {
        if (intervalRef.current) clearInterval(intervalRef.current);
      }
    }

    const intervalRef = { current: null as ReturnType<typeof setInterval> | null };
    void tick(false);
    intervalRef.current = setInterval(() => void tick(true), 3000);
    return () => {
      cancelled = true;
      if (intervalRef.current) clearInterval(intervalRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scanId, selectedSeverities.join(','), selectedFile]);

  // Mirror the latest `detail` into a ref so the polling tick reads fresh
  // status without recreating the interval on every fetch.
  const detailRef = useRef<QueryAnalysisDetail | null>(null);
  useEffect(() => {
    detailRef.current = detail;
  }, [detail]);

  const filteredFindings = useMemo(() => {
    if (!detail) return [];
    let list = detail.findings;
    if (tab === 'security') list = list.filter((f) => SECURITY_CATEGORIES.has(f.category));
    if (tab === 'performance') list = list.filter((f) => !SECURITY_CATEGORIES.has(f.category));
    const q = search.trim().toLowerCase();
    if (q) {
      list = list.filter((f) => {
        const hay = `${f.message} ${f.recommendation} ${f.category} ${f.filePath} ${f.snippet ?? ''} ${f.sqlText ?? ''}`.toLowerCase();
        return hay.includes(q);
      });
    }
    return list;
  }, [detail, tab, search]);

  const groupedByFile = useMemo(() => {
    const m = new Map<string, QueryFindingItem[]>();
    for (const f of filteredFindings) {
      const list = m.get(f.filePath) ?? [];
      list.push(f);
      m.set(f.filePath, list);
    }
    return m;
  }, [filteredFindings]);

  if (loading && !detail) {
    return (
      <Card>
        <CardContent className="p-6 text-sm text-muted-foreground">Loading query analysis…</CardContent>
      </Card>
    );
  }

  if (notFound || !detail) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Shield className="h-4 w-4" /> Query analysis
          </CardTitle>
          <CardDescription>
            No analysis exists for this scan yet. New scans get analyzed automatically; older scans
            won&apos;t.
          </CardDescription>
        </CardHeader>
      </Card>
    );
  }

  const fileEntries = Array.from(groupedByFile.entries());
  const visibleEntries = fileEntries.slice(0, visibleFiles);
  const hasMore = fileEntries.length > visibleFiles;

  function toggleSeverity(s: QueryFindingSeverity) {
    setSelectedSeverities((prev) =>
      prev.includes(s) ? prev.filter((x) => x !== s) : [...prev, s],
    );
  }

  return (
    <Card>
      <CardHeader className="space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <CardTitle className="flex items-center gap-2">
              <Shield className="h-4 w-4 text-primary" />
              Query analysis
              <Badge variant={statusVariant(detail.status)}>{detail.status}</Badge>
            </CardTitle>
            <CardDescription>
              {detail.findingsTotal} finding(s) across {detail.filesAnalyzed} file(s). Completed{' '}
              {formatDate(detail.completedAt)}.
            </CardDescription>
          </div>
          {detail.bySeverity && <SeverityCountsInline counts={detail.bySeverity} />}
        </div>

        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex h-10 rounded-lg border border-border bg-card p-1">
              <TabButton active={tab === 'all'} onClick={() => setTab('all')}>
                All
              </TabButton>
              <TabButton active={tab === 'security'} onClick={() => setTab('security')}>
                <AlertTriangle className="h-3 w-3" /> Security
              </TabButton>
              <TabButton active={tab === 'performance'} onClick={() => setTab('performance')}>
                Performance
              </TabButton>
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

            {files.length > 0 && (
              <select
                value={selectedFile ?? ''}
                onChange={(e) => setSelectedFile(e.target.value || null)}
                className="h-10 max-w-[260px] truncate rounded-lg border border-border bg-card px-3 text-sm transition-colors focus:border-primary focus:outline-none focus:ring-4 focus:ring-primary/15"
              >
                <option value="">All files ({files.length})</option>
                {files.map((f) => (
                  <option key={f} value={f}>
                    {f}
                  </option>
                ))}
              </select>
            )}

            {(selectedFile || selectedSeverities.length < ALL_SEVERITIES.length || search) && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setSelectedFile(null);
                  setSelectedSeverities(ALL_SEVERITIES);
                  setSearch('');
                }}
              >
                <X className="h-3 w-3" /> Clear
              </Button>
            )}
          </div>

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
        {detail.errorMessage && (
          <div className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2.5 text-sm text-destructive">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{detail.errorMessage}</span>
          </div>
        )}

        {fileEntries.length === 0 ? (
          <div className="rounded-lg border border-success/40 bg-success/5 px-4 py-3 text-sm text-success">
            No findings match the current filters.
          </div>
        ) : (
          <>
            {visibleEntries.map(([file, items]) => (
              <FileFindingGroup key={file} file={file} findings={items} />
            ))}
            {hasMore && (
              <button
                type="button"
                onClick={() => setVisibleFiles((n) => n + 12)}
                className="w-full rounded-xl border border-dashed border-border bg-card px-4 py-3 text-sm font-medium text-muted-foreground transition-colors hover:bg-accent/40 hover:text-foreground"
              >
                Show {Math.min(12, fileEntries.length - visibleFiles)} more files (
                {fileEntries.length - visibleFiles} remaining)
              </button>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

function FileFindingGroup({ file, findings }: { file: string; findings: QueryFindingItem[] }) {
  return (
    <div className="overflow-hidden rounded-xl border border-border/70 bg-card transition-shadow hover:shadow-soft">
      <div className="flex items-center justify-between gap-3 border-b border-border/60 bg-muted/30 px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
            <FileCode className="h-3.5 w-3.5" />
          </div>
          <span className="truncate font-mono text-xs">{file}</span>
        </div>
        <Badge variant="outline">{findings.length}</Badge>
      </div>
      <div className="divide-y divide-border/60">
        {findings.slice(0, PAGE_SIZE).map((f) => (
          <FindingRow key={f.id} finding={f} />
        ))}
      </div>
      {findings.length > PAGE_SIZE && (
        <div className="border-t border-border/60 bg-muted/20 px-4 py-2 text-xs text-muted-foreground">
          Showing first {PAGE_SIZE} of {findings.length} findings — narrow filters to see more.
        </div>
      )}
    </div>
  );
}

function FindingRow({ finding }: { finding: QueryFindingItem }) {
  return (
    <div className="space-y-2 px-4 py-3">
      <div className="flex flex-wrap items-start gap-2">
        <SeverityPill severity={finding.severity} />
        <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px]">
          {finding.category}
        </code>
        <span className="text-[11px] text-muted-foreground">
          line {finding.lineNumber}
          {finding.columnNumber ? `:${finding.columnNumber}` : ''}
        </span>
        {finding.methodName && (
          <Badge variant="outline" className="text-[11px]">
            {finding.receiverName ? `${finding.receiverName}.` : ''}
            {finding.methodName}()
          </Badge>
        )}
      </div>
      <div className="text-sm">{finding.message}</div>
      {finding.snippet && (
        <pre className="overflow-x-auto whitespace-pre-wrap rounded-lg border border-border/60 bg-muted/30 px-3 py-2 font-mono text-xs">
          {finding.snippet}
        </pre>
      )}
      {finding.sqlText && finding.sqlText !== finding.snippet && (
        <pre className="overflow-x-auto whitespace-pre-wrap rounded-lg border border-border/60 bg-muted/30 px-3 py-2 font-mono text-xs">
          {finding.sqlText}
        </pre>
      )}
      <div className="text-sm text-muted-foreground">
        <strong className="text-foreground">Recommendation:</strong> {finding.recommendation}
      </div>
      <AiInsight kind="QUERY" findingId={finding.id} />
    </div>
  );
}

function SeverityPill({ severity }: { severity: QueryFindingSeverity }) {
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

function statusVariant(s: QueryAnalysisDetail['status']) {
  switch (s) {
    case 'COMPLETED':
      return 'success' as const;
    case 'RUNNING':
    case 'QUEUED':
      return 'warning' as const;
    case 'FAILED':
      return 'destructive' as const;
  }
}

function SeverityCountsInline({ counts }: { counts: Record<QueryFindingSeverity, number> }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1 text-xs">
      {ALL_SEVERITIES.filter((s) => (counts[s] ?? 0) > 0).map((s) => (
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

function TabButton({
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

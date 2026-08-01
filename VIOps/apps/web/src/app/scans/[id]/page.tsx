import { notFound } from 'next/navigation';
import {
  AlertTriangle,
  Boxes,
  Calendar,
  Code,
  Database,
  FileCode,
  GitCommit,
  Layers,
  Sparkles,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { PageHeader } from '@/components/ui/page-header';
import { StatCard } from '@/components/ui/stat-card';
import { ScanStatusBadge } from '@/components/scan-status-badge';
import { ScanAutoRefresh } from './scan-auto-refresh';
import { ScanTabs } from './scan-tabs';
import { DbaAssistantPanel } from './dba-assistant-panel';
import { DeleteScanButton } from './delete-scan-button';
import { DownloadReportButton } from './download-report-button';
import { ApiError, getScan } from '@/lib/api-client';
import { formatDate, shortSha } from '@/lib/utils';

export const dynamic = 'force-dynamic';

const TERMINAL_STATUSES = new Set(['COMPLETED', 'FAILED']);

export default async function ScanDetailPage({ params }: { params: { id: string } }) {
  let scan;
  try {
    scan = await getScan(params.id);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) {
      notFound();
    }

    return (
      <div className="space-y-6">
        <PageHeader
          breadcrumbs={[
            { label: 'Scans', href: '/scans' },
            { label: 'Repository', href: '/scans' },
            { label: params.id.substring(0, 8) },
          ]}
          title="Scan"
          badge={<Badge variant="destructive">Unavailable</Badge>}
          actions={null}
          meta={null}
        />

        <Card className="border-destructive/30 bg-destructive/5">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-destructive">
              Scan data temporarily unavailable
            </CardTitle>
            <CardDescription>
              The API or worker could not load this scan right now. This is usually a temporary
              backend issue, not a missing scan.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap items-center gap-3">
            <Button asChild variant="outline">
              <a href={`/scans/${params.id}`}>Retry</a>
            </Button>
            <span className="text-sm text-muted-foreground">
              If this keeps happening, check the API and worker logs.
            </span>
          </CardContent>
        </Card>
      </div>
    );
  }

  const stats = (scan.stats as Record<string, number> | null) ?? {};

  return (
    <div className="space-y-6">
      {!(scan.isPipelineCompleted ?? TERMINAL_STATUSES.has(scan.status)) && <ScanAutoRefresh />}

      <PageHeader
        breadcrumbs={[
          { label: 'Scans', href: '/scans' },
          { label: 'Repository', href: `/repositories/${scan.repositoryId}` },
          { label: scan.id.substring(0, 8) },
        ]}
        title="Scan"
        badge={
          <span className="flex items-center gap-2">
            <ScanStatusBadge status={scan.status} />
            <Badge variant="outline">{scan.trigger}</Badge>
          </span>
        }
        actions={
          <div className="flex items-center gap-2">
            {scan.status === 'COMPLETED' && <DownloadReportButton scanId={scan.id} />}
            <DeleteScanButton scanId={scan.id} repositoryId={scan.repositoryId} />
          </div>
        }
        meta={
          <>
            <span className="inline-flex items-center gap-1.5">
              <Code className="h-3 w-3" /> Branch
              <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px]">
                {scan.branch}
              </code>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <GitCommit className="h-3 w-3" /> Commit
              <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px]">
                {shortSha(scan.commitSha)}
              </code>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Calendar className="h-3 w-3" /> Started {formatDate(scan.startedAt)}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Calendar className="h-3 w-3" /> Completed {formatDate(scan.completedAt)}
            </span>
          </>
        }
      />

      <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
        <StatCard
          label="Files scanned"
          value={stats.filesScanned ?? '—'}
          icon={FileCode}
          tone="primary"
        />
        <StatCard
          label="Services"
          value={stats.servicesDetected ?? scan.services.length}
          icon={Boxes}
          tone="success"
        />
        <StatCard label="Models" value={stats.modelsDetected ?? '—'} icon={Layers} tone="primary" />
        <StatCard
          label="Columns"
          value={stats.columnsDetected ?? '—'}
          icon={Database}
          tone="neutral"
        />
      </div>

      {scan.errorMessage && (
        <Card className="border-destructive/30 bg-destructive/5">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-destructive">
              <AlertTriangle className="h-4 w-4" />
              Scan error
            </CardTitle>
          </CardHeader>
          <CardContent>
            <pre className="overflow-x-auto whitespace-pre-wrap rounded-md bg-card p-3 text-xs">
              {scan.errorMessage}
            </pre>
          </CardContent>
        </Card>
      )}

      <ScanTabs scan={scan} />

      <DbaAssistantPanel scanId={scan.id} />
    </div>
  );
}

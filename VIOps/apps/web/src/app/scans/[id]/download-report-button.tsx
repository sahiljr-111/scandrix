'use client';

import { useState } from 'react';
import { Download, FileDown, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/toast';
import {
  getDriftReport,
  getOptimizationReport,
  getQueryAnalysis,
  getScan,
  listDriftReports,
  listOptimizationReports,
} from '@/lib/api-client';
import { buildScanReport, reportFilename } from '@/lib/scan-report';

const ALL_SEVERITIES = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO'] as const;

/**
 * Fetches the full scan + drift + query + optimization payloads, assembles a
 * self-contained HTML report, and triggers a browser download. Everything
 * happens client-side; no new backend route needed.
 */
export function DownloadReportButton({ scanId }: { scanId: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleDownload() {
    setBusy(true);
    setError(null);
    const startedAt = Date.now();
    try {
      // Re-fetch scan rather than relying on parent — keeps the button
      // self-contained and side-effect-free.
      const scan = await getScan(scanId);

      // Fan-out reads. Query analysis is optional (older scans don't have it).
      // The logo SVG is fetched in parallel so the report stays self-contained
      // (we inline the markup rather than referencing the URL, which would
      // break the moment the file is opened off our origin).
      const [driftList, optList, qaResult, logoSvg] = await Promise.all([
        listDriftReports(scanId).catch(() => ({ items: [], total: 0 })),
        listOptimizationReports(scanId).catch(() => ({ items: [], total: 0 })),
        getQueryAnalysis(scanId, { severities: [...ALL_SEVERITIES] }).catch(() => null),
        fetch('/assets/logo/logo-mark.svg')
          .then((r) => (r.ok ? r.text() : null))
          .catch(() => null),
      ]);

      // Pull full detail for every drift / optimization report so the report
      // mirrors the on-screen scan-detail page.
      const [driftReports, optimizationReports] = await Promise.all([
        Promise.all(
          driftList.items.map((r) =>
            getDriftReport(r.id, { severities: [...ALL_SEVERITIES] }).catch(() => null),
          ),
        ),
        Promise.all(
          optList.items.map((r) =>
            getOptimizationReport(r.id, { severities: [...ALL_SEVERITIES] }).catch(() => null),
          ),
        ),
      ]);

      const html = buildScanReport({
        scan,
        driftReports: driftReports.filter((r): r is NonNullable<typeof r> => r !== null),
        queryAnalysis: qaResult,
        optimizationReports: optimizationReports.filter(
          (r): r is NonNullable<typeof r> => r !== null,
        ),
        logoSvg,
      });

      // Trigger download via Blob + anchor click.
      const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = reportFilename(scan);
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
      toast({
        tone: 'success',
        title: 'Report downloaded',
        description: `${reportFilename(scan)} · built in ${elapsed}s.`,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to build report.';
      setError(message);
      toast({ tone: 'error', title: 'Report build failed', description: message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <Button
        type="button"
        variant="outline"
        onClick={handleDownload}
        disabled={busy}
        title="Download a shareable HTML report of this scan"
      >
        {busy ? (
          <>
            <Loader2 className="h-4 w-4 animate-spin" /> Building…
          </>
        ) : (
          <>
            <FileDown className="h-4 w-4" /> Download report
          </>
        )}
      </Button>
      {error && (
        <span className="text-[11px] text-destructive" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}

// Avoid tree-shake removal of the alternative icon — kept in case we want
// to swap icons quickly later.
void Download;

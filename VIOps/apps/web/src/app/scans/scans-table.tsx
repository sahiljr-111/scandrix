'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { ArrowRight, GitBranch, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { DataTable, type DataTableColumn } from '@/components/ui/data-table';
import { toast } from '@/components/ui/toast';
import { ScanStatusBadge } from '@/components/scan-status-badge';
import { deleteScan, type ScanSummary } from '@/lib/api-client';
import { formatDate, shortSha } from '@/lib/utils';

const STATUS_OPTIONS = [
  { value: '', label: 'All statuses' },
  { value: 'COMPLETED', label: 'Completed' },
  { value: 'RUNNING', label: 'Running' },
  { value: 'QUEUED', label: 'Queued' },
  { value: 'CLONING', label: 'Cloning' },
  { value: 'SCANNING', label: 'Scanning' },
  { value: 'PARSING', label: 'Parsing' },
  { value: 'FAILED', label: 'Failed' },
];

const TRIGGER_OPTIONS = [
  { value: '', label: 'All triggers' },
  { value: 'MANUAL', label: 'Manual' },
  { value: 'WEBHOOK', label: 'Webhook' },
  { value: 'SCHEDULED', label: 'Scheduled' },
];

export function ScansTable({ rows }: { rows: ScanSummary[] }) {
  const router = useRouter();
  const [status, setStatus] = useState('');
  const [trigger, setTrigger] = useState('');
  const [branch, setBranch] = useState('');
  const [pendingDelete, setPendingDelete] = useState<ScanSummary | null>(null);
  const [deleting, setDeleting] = useState(false);
  // Track locally-deleted ids so the row vanishes immediately even before
  // the server refresh propagates — feels snappier.
  const [hiddenIds, setHiddenIds] = useState<Set<string>>(new Set());

  // Branch filter dropdown options = unique branches present in the loaded
  // scans. No extra API call. Sorted for predictable order.
  const branchOptions = [
    { value: '', label: 'All branches' },
    ...Array.from(new Set(rows.map((r) => r.branch).filter(Boolean)))
      .sort((a, b) => a.localeCompare(b))
      .map((b) => ({ value: b, label: b })),
  ];

  const filtered = rows.filter((r) => {
    if (hiddenIds.has(r.id)) return false;
    if (status && r.status !== status) return false;
    if (trigger && r.trigger !== trigger) return false;
    if (branch && r.branch !== branch) return false;
    return true;
  });

  async function onConfirmDelete() {
    if (!pendingDelete) return;
    setDeleting(true);
    const target = pendingDelete;
    try {
      await deleteScan(target.id);
      setHiddenIds((prev) => new Set(prev).add(target.id));
      toast({ tone: 'success', title: 'Scan deleted' });
      setPendingDelete(null);
      router.refresh();
    } catch (err) {
      toast({
        tone: 'error',
        title: 'Delete failed',
        description: err instanceof Error ? err.message : 'Unknown error.',
      });
    } finally {
      setDeleting(false);
    }
  }

  const columns: DataTableColumn<ScanSummary>[] = [
    {
      id: 'status',
      header: 'Status',
      width: 'w-32',
      cell: (s) => <ScanStatusBadge status={s.status} />,
    },
    {
      id: 'branch',
      header: 'Branch',
      cell: (s) => (
        <span className="inline-flex items-center gap-1.5 text-sm font-medium">
          <GitBranch className="h-3.5 w-3.5 text-muted-foreground" />
          {s.branch}
        </span>
      ),
    },
    {
      id: 'commit',
      header: 'Commit',
      width: 'w-32',
      cell: (s) => (
        <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">
          {shortSha(s.commitSha)}
        </code>
      ),
    },
    {
      id: 'trigger',
      header: 'Trigger',
      width: 'w-28',
      cell: (s) => <Badge variant="outline">{s.trigger}</Badge>,
    },
    {
      id: 'started',
      header: 'Started',
      cell: (s) => (
        <span className="text-xs text-muted-foreground">{formatDate(s.startedAt)}</span>
      ),
    },
    {
      id: 'completed',
      header: 'Completed',
      cell: (s) => (
        <span className="text-xs text-muted-foreground">{formatDate(s.completedAt)}</span>
      ),
    },
    {
      id: 'action',
      header: null,
      width: 'w-24',
      align: 'right',
      cell: (s) => (
        <div className="flex justify-end gap-1" onClick={(e) => e.stopPropagation()}>
          <button
            type="button"
            className="icon-button"
            onClick={(e) => {
              e.stopPropagation();
              setPendingDelete(s);
            }}
            title="Delete scan"
            aria-label="Delete scan"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
          <span className="icon-button" aria-hidden="true">
            <ArrowRight className="h-3.5 w-3.5" />
          </span>
        </div>
      ),
    },
  ];

  return (
    <>
      <DataTable
        rows={filtered}
        columns={columns}
        searchAccessor={(s) => `${s.branch} ${s.commitSha ?? ''} ${s.status} ${s.trigger}`}
        filters={[
          { id: 'status', label: 'Status', value: status, onChange: setStatus, options: STATUS_OPTIONS },
          {
            id: 'branch',
            label: 'Branch',
            value: branch,
            onChange: setBranch,
            options: branchOptions,
          },
          {
            id: 'trigger',
            label: 'Trigger',
            value: trigger,
            onChange: setTrigger,
            options: TRIGGER_OPTIONS,
          },
        ]}
        pageSize={10}
        onRowClick={(s) => router.push(`/scans/${s.id}`)}
        rowKey={(s) => s.id}
        searchPlaceholder="Search by branch, commit, status…"
      />
      <ConfirmDialog
        open={pendingDelete !== null}
        onOpenChange={(o) => !deleting && !o && setPendingDelete(null)}
        destructive
        busy={deleting}
        title={pendingDelete ? `Delete scan on ${pendingDelete.branch}?` : 'Delete scan?'}
        description={
          <span>
            Removes the scan and all its findings (drift, query analysis, optimization).
            Inspected database snapshots are kept. This cannot be undone.
          </span>
        }
        confirmLabel="Delete scan"
        onConfirm={onConfirmDelete}
      />
    </>
  );
}

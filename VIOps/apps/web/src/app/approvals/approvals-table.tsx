'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { DataTable, type DataTableColumn } from '@/components/ui/data-table';
import { ExecutionStatusBadge } from '../query-analyzer/executions/_status-badge';
import type { QueryExecutionStatus, QueryRiskLevel } from '@/lib/api-client';
import { formatDate } from '@/lib/utils';

type Row = {
  id: string;
  status: QueryExecutionStatus;
  scheduledAt: string | null;
  createdAt: string;
  sqlExecuted: string;
  approvalNote: string | null;
  rejectionReason: string | null;
  triggeredBy: string;
  assessment: {
    id: string;
    riskLevel: QueryRiskLevel;
    targetDb: { id: string; label: string; databaseName: string };
  };
};

// Default to "All statuses" so DEVOPS open the page on the full history.
// "Pending review" is one click away when they want to focus on the work
// queue. The `pendingCount` in the page header still surfaces how many
// rows need action even when the filter is wide.
const STATUS_OPTIONS = [
  { value: '', label: 'All statuses' },
  { value: 'PENDING_APPROVAL', label: 'Pending review' },
  { value: 'QUEUED', label: 'Queued' },
  { value: 'RUNNING', label: 'Running' },
  { value: 'COMPLETED', label: 'Completed' },
  { value: 'REJECTED', label: 'Rejected' },
  { value: 'FAILED', label: 'Failed' },
  { value: 'CANCELLED', label: 'Cancelled' },
];

const RISK_OPTIONS = [
  { value: '', label: 'All risk levels' },
  { value: 'SAFE', label: 'SAFE' },
  { value: 'LOW', label: 'LOW' },
  { value: 'MEDIUM', label: 'MEDIUM' },
  { value: 'HIGH', label: 'HIGH' },
  { value: 'CRITICAL', label: 'CRITICAL' },
];

function riskBadge(level: QueryRiskLevel) {
  if (level === 'CRITICAL' || level === 'HIGH') return <Badge variant="destructive">{level}</Badge>;
  if (level === 'MEDIUM') return <Badge variant="warning">{level}</Badge>;
  if (level === 'SAFE') return <Badge variant="success">{level}</Badge>;
  return <Badge variant="outline">{level}</Badge>;
}

/**
 * Combined review queue + history. Default filter is PENDING_APPROVAL so
 * the page still functions as an "action this" queue, but switching the
 * status dropdown reveals approved/rejected/completed submissions from
 * other users so reviewers have a single place to see the full history.
 */
export function ApprovalsTable({ rows }: { rows: Row[] }) {
  const router = useRouter();
  const [status, setStatus] = useState<string>('');
  const [risk, setRisk] = useState('');

  const filtered = rows.filter((r) => {
    if (status && r.status !== status) return false;
    if (risk && r.assessment.riskLevel !== risk) return false;
    return true;
  });

  const columns: DataTableColumn<Row>[] = [
    {
      id: 'status',
      header: 'Status',
      width: 'w-32',
      align: 'center',
      cell: (e) => <ExecutionStatusBadge status={e.status} />,
    },
    {
      id: 'risk',
      header: 'Risk',
      width: 'w-24',
      align: 'center',
      cell: (e) => riskBadge(e.assessment.riskLevel),
    },
    {
      id: 'target',
      header: 'Target DB',
      cell: (e) => (
        <div className="flex flex-col gap-0.5">
          <span className="text-sm font-medium">{e.assessment.targetDb.label}</span>
          <code className="text-[10px] text-muted-foreground">
            {e.assessment.targetDb.databaseName}
          </code>
        </div>
      ),
    },
    {
      id: 'submitter',
      header: 'Submitted by',
      width: 'w-56',
      cell: (e) => <span className="text-xs">{e.triggeredBy}</span>,
    },
    {
      id: 'sql',
      header: 'SQL',
      cell: (e) => (
        <code className="block max-w-md truncate font-mono text-xs text-muted-foreground">
          {e.sqlExecuted}
        </code>
      ),
    },
    {
      id: 'note',
      header: 'Justification / reason',
      cell: (e) => {
        // For REJECTED rows the rejection reason is more useful than the
        // submitter's original justification — surface whichever exists.
        const text = e.rejectionReason
          ? `Rejected: ${e.rejectionReason}`
          : e.approvalNote
            ? `“${e.approvalNote}”`
            : '—';
        return (
          <span
            className={`line-clamp-1 text-[11px] italic ${
              e.rejectionReason ? 'text-destructive' : 'text-muted-foreground'
            }`}
          >
            {text}
          </span>
        );
      },
    },
    {
      // Submitter's requested run window. Null = "run immediately after
      // approval, subject to the 60s grace window".
      id: 'runWindow',
      header: 'Run window',
      width: 'w-44',
      cell: (e) => (
        <span className="text-xs text-muted-foreground">
          {e.scheduledAt ? formatDate(e.scheduledAt) : 'Immediate'}
        </span>
      ),
    },
    {
      id: 'submittedAt',
      header: 'Submitted',
      width: 'w-44',
      cell: (e) => (
        <span className="text-xs text-muted-foreground">{formatDate(e.createdAt)}</span>
      ),
    },
    {
      id: 'action',
      header: null,
      width: 'w-12',
      align: 'right',
      cell: () => (
        <span className="icon-button ml-auto">
          <ArrowRight className="h-3.5 w-3.5" />
        </span>
      ),
    },
  ];

  return (
    <DataTable
      rows={filtered}
      columns={columns}
      searchAccessor={(e) =>
        `${e.sqlExecuted} ${e.assessment.targetDb.label} ${e.assessment.targetDb.databaseName} ${e.triggeredBy} ${e.approvalNote ?? ''} ${e.rejectionReason ?? ''}`
      }
      filters={[
        { id: 'status', label: 'Status', value: status, onChange: setStatus, options: STATUS_OPTIONS },
        { id: 'risk', label: 'Risk', value: risk, onChange: setRisk, options: RISK_OPTIONS },
      ]}
      pageSize={10}
      onRowClick={(e) => router.push(`/query-analyzer/executions/${e.id}`)}
      rowKey={(e) => e.id}
      searchPlaceholder="Search by SQL, target DB, submitter…"
    />
  );
}

'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { DataTable, type DataTableColumn } from '@/components/ui/data-table';
import { ExecutionStatusBadge } from './_status-badge';
import type { QueryExecutionStatus, QueryRiskLevel } from '@/lib/api-client';
import { formatDate } from '@/lib/utils';

type Row = {
  id: string;
  status: QueryExecutionStatus;
  scheduledAt: string | null;
  completedAt: string | null;
  sqlExecuted: string;
  assessment: {
    id: string;
    riskLevel: QueryRiskLevel;
    targetDb: { id: string; label: string; databaseName: string };
  };
};

const STATUS_OPTIONS = [
  { value: '', label: 'All statuses' },
  { value: 'PENDING_APPROVAL', label: 'Pending review' },
  { value: 'REJECTED', label: 'Rejected' },
  { value: 'QUEUED', label: 'Queued' },
  { value: 'RUNNING', label: 'Running' },
  { value: 'PAUSED_FOR_LOAD', label: 'Paused for load' },
  { value: 'PAUSED_FOR_WINDOW', label: 'Paused for window' },
  { value: 'RESCHEDULED', label: 'Rescheduled' },
  { value: 'COMPLETED', label: 'Completed' },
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
  if (level === 'CRITICAL') return <Badge variant="destructive">{level}</Badge>;
  if (level === 'HIGH') return <Badge variant="destructive">{level}</Badge>;
  if (level === 'MEDIUM') return <Badge variant="warning">{level}</Badge>;
  if (level === 'SAFE') return <Badge variant="success">{level}</Badge>;
  return <Badge variant="outline">{level}</Badge>;
}

export function ExecutionsTable({ rows }: { rows: Row[] }) {
  const router = useRouter();
  const [status, setStatus] = useState('');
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
      id: 'sql',
      header: 'SQL',
      cell: (e) => (
        <code className="block max-w-md truncate font-mono text-xs text-muted-foreground">
          {e.sqlExecuted}
        </code>
      ),
    },
    {
      id: 'scheduled',
      header: 'Scheduled',
      width: 'w-44',
      cell: (e) => (
        <span className="text-xs text-muted-foreground">{formatDate(e.scheduledAt)}</span>
      ),
    },
    {
      id: 'completed',
      header: 'Completed',
      width: 'w-44',
      cell: (e) => (
        <span className="text-xs text-muted-foreground">{formatDate(e.completedAt)}</span>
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
        `${e.sqlExecuted} ${e.assessment.targetDb.label} ${e.assessment.targetDb.databaseName} ${e.status} ${e.assessment.riskLevel}`
      }
      filters={[
        {
          id: 'status',
          label: 'Status',
          value: status,
          onChange: setStatus,
          options: STATUS_OPTIONS,
        },
        { id: 'risk', label: 'Risk', value: risk, onChange: setRisk, options: RISK_OPTIONS },
      ]}
      pageSize={10}
      onRowClick={(e) => router.push(`/query-analyzer/executions/${e.id}`)}
      rowKey={(e) => e.id}
      searchPlaceholder="Search by SQL, target DB, status…"
    />
  );
}

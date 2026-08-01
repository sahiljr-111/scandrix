import { Badge } from '@/components/ui/badge';
import type { QueryExecutionStatus } from '@/lib/api-client';

export function ExecutionStatusBadge({ status }: { status: QueryExecutionStatus }) {
  switch (status) {
    case 'COMPLETED':
      return <Badge variant="success">Completed</Badge>;
    case 'RUNNING':
      return <Badge variant="warning">Running</Badge>;
    case 'QUEUED':
    case 'PENDING':
      return <Badge variant="secondary">{status}</Badge>;
    case 'PAUSED_FOR_LOAD':
      return <Badge variant="warning">Paused for load</Badge>;
    case 'PAUSED_FOR_WINDOW':
      return <Badge variant="warning">Paused for window</Badge>;
    case 'RESCHEDULED':
      return <Badge variant="outline">Rescheduled</Badge>;
    case 'PENDING_APPROVAL':
      return <Badge variant="warning">Pending review</Badge>;
    case 'REJECTED':
      return <Badge variant="destructive">Rejected</Badge>;
    case 'FAILED':
      return <Badge variant="destructive">Failed</Badge>;
    case 'CANCELLED':
      return <Badge variant="outline">Cancelled</Badge>;
  }
}

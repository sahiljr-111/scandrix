import { Badge } from '@/components/ui/badge';

const STATUS_MAP: Record<string, { label: string; variant: 'default' | 'secondary' | 'success' | 'warning' | 'destructive' }> = {
  QUEUED: { label: 'Queued', variant: 'secondary' },
  CLONING: { label: 'Cloning', variant: 'warning' },
  SCANNING: { label: 'Scanning', variant: 'warning' },
  PARSING: { label: 'Parsing', variant: 'warning' },
  COMPLETED: { label: 'Completed', variant: 'success' },
  FAILED: { label: 'Failed', variant: 'destructive' },
};

export function ScanStatusBadge({ status }: { status: string }) {
  const cfg = STATUS_MAP[status] ?? { label: status, variant: 'default' as const };
  return <Badge variant={cfg.variant}>{cfg.label}</Badge>;
}

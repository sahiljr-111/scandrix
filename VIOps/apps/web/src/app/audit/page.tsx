import { notFound } from 'next/navigation';
import { ShieldAlert } from 'lucide-react';
import { getCurrentUser, listAuditLog } from '@/lib/api-client';
import { AuditTable } from './audit-table';

/**
 * DEVOPS-only audit log surface. NORMAL users get 404'd before the API is
 * even hit. We fetch a reasonable page size (200) and let the table search
 * client-side; the API also accepts ?action= and ?actorId= for direct
 * navigation from a specific record.
 */
export default async function AuditPage({
  searchParams,
}: {
  searchParams: { action?: string; actorId?: string };
}) {
  const me = await getCurrentUser();
  if (me.role !== 'DEVOPS') notFound();

  const { entries } = await listAuditLog({
    take: 200,
    action: searchParams.action,
    actorId: searchParams.actorId,
  });

  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <div className="flex items-center gap-2">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl gradient-primary text-white shadow-sm">
            <ShieldAlert className="h-4 w-4" />
          </div>
          <h1 className="text-2xl font-semibold tracking-tight">Audit log</h1>
        </div>
        <p className="text-sm text-muted-foreground">
          Append-only history of security-relevant actions. Latest {entries.length}{' '}
          entries.
        </p>
      </header>

      <AuditTable initialEntries={entries} />
    </div>
  );
}

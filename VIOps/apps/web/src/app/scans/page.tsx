import { Activity } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/page-header';
import { ScansTable } from './scans-table';
import { listScans } from '@/lib/api-client';

export const dynamic = 'force-dynamic';

export default async function ScansPage() {
  const data = await listScans().catch(() => ({ items: [], total: 0 }));

  return (
    <div className="space-y-6">
      <PageHeader
        title="Scans"
        description="Recent scans across all onboarded repositories."
        meta={
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-1.5 w-1.5 rounded-full bg-success" />
            {data.items.length} of latest {data.total ?? data.items.length}
          </span>
        }
      />

      {data.items.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center px-4 py-16 text-center">
            <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-accent text-accent-foreground">
              <Activity className="h-6 w-6" />
            </div>
            <div className="text-lg font-semibold">No scans yet</div>
            <p className="mt-1 max-w-sm text-sm text-muted-foreground">
              Trigger a scan from a repository to see drift, query analysis, and optimization
              findings here.
            </p>
          </CardContent>
        </Card>
      ) : (
        <ScansTable rows={data.items} />
      )}
    </div>
  );
}

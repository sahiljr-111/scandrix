import { Database } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/page-header';
import { listDatabases } from '@/lib/api-client';
import { DatabasesPanel } from './databases-panel';

export const dynamic = 'force-dynamic';

export default async function DatabasesPage() {
  const data = await listDatabases().catch(() => ({ items: [], total: 0 }));

  return (
    <div className="space-y-6">
      <PageHeader
        title="Databases"
        description="Global registry of database connections. Tag each one with an environment (Staging / Production / Other), then attach the ones a repository needs from its detail page."
        meta={
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-1.5 w-1.5 rounded-full bg-success" />
            {data.items.length} connection{data.items.length === 1 ? '' : 's'} registered
          </span>
        }
      />

      {data.items.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center px-4 py-16 text-center">
            <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-accent text-accent-foreground">
              <Database className="h-6 w-6" />
            </div>
            <div className="text-lg font-semibold">No database connections yet</div>
            <p className="mt-1 max-w-md text-sm text-muted-foreground">
              Add a connection here, tag it with an environment, then attach it to a repository
              from its detail page to enable scanning.
            </p>
            <DatabasesPanel initial={[]} className="mt-6 w-full max-w-2xl text-left" />
          </CardContent>
        </Card>
      ) : (
        <DatabasesPanel initial={data.items} />
      )}
    </div>
  );
}

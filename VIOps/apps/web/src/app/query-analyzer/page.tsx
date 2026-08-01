import Link from 'next/link';
import { Database, ListChecks, AlertTriangle, Sparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/page-header';
import {
  getCurrentUser,
  listQueryAnalyzerTargets,
  type QueryAnalyzerTargetDb,
  type UserRole,
} from '@/lib/api-client';
import { QueryAnalyzerClient } from './query-analyzer-client';

export const dynamic = 'force-dynamic';

export default async function QueryAnalyzerPage() {
  let targets: QueryAnalyzerTargetDb[] = [];
  let role: UserRole = 'NORMAL';
  let error: string | null = null;
  try {
    const [data, me] = await Promise.all([listQueryAnalyzerTargets(), getCurrentUser()]);
    targets = data.items;
    role = me.role;
  } catch (err) {
    error = err instanceof Error ? err.message : 'Failed to load target databases.';
  }

  if (error) {
    return (
      <Card className="border-destructive/30 bg-destructive/5">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-destructive">
            <AlertTriangle className="h-4 w-4" />
            Could not reach the API
          </CardTitle>
          <CardDescription>{error}</CardDescription>
        </CardHeader>
      </Card>
    );
  }

  if (targets.length === 0) {
    return (
      <Card>
        <CardContent className="flex flex-col items-center justify-center px-4 py-16 text-center">
          <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-accent text-accent-foreground">
            <Sparkles className="h-6 w-6" />
          </div>
          <div className="text-lg font-semibold">No target databases onboarded yet</div>
          <p className="mt-1 max-w-md text-sm text-muted-foreground">
            The Query Analyzer needs a target database to validate against. Onboard one from a
            repository&apos;s detail page first, run an inspection, then come back.
          </p>
          <Button asChild variant="gradient" className="mt-5">
            <Link href="/repositories">Go to repositories</Link>
          </Button>
        </CardContent>
      </Card>
    );
  }

  const targetsWithSnapshots = targets.filter((t) => t.latestSnapshot !== null);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Query Analyzer"
        description="Convert natural language into safe SQL, or validate an existing query — across any onboarded target DB. Schedule risky operations, run safe ones on demand. Production safety is enforced by static analysis; AI handles translation only."
        actions={
          <Button asChild variant="outline">
            <Link href="/query-analyzer/executions">
              <ListChecks className="h-4 w-4" /> Executions
            </Link>
          </Button>
        }
      />

      {targetsWithSnapshots.length === 0 && (
        <Card className="border-warning/40 bg-warning/5">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-amber-700 dark:text-amber-300">
              <Database className="h-4 w-4" /> No snapshots available yet
            </CardTitle>
            <CardDescription>
              Every target DB needs at least one completed inspection before the analyzer can
              validate queries against its schema. Run a scan (or click ▶ on the target DB) first.
            </CardDescription>
          </CardHeader>
        </Card>
      )}

      <QueryAnalyzerClient targets={targets} role={role} />
    </div>
  );
}

import Link from 'next/link';
import { GitBranch, Plus, Database, Calendar } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/page-header';
import { listRepositories } from '@/lib/api-client';
import { formatDate } from '@/lib/utils';

export const dynamic = 'force-dynamic';

export default async function RepositoriesPage() {
  let repos: Awaited<ReturnType<typeof listRepositories>>['items'] = [];
  let error: string | null = null;

  try {
    const data = await listRepositories();
    repos = data.items;
  } catch (err) {
    error = err instanceof Error ? err.message : 'Failed to load repositories.';
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Repositories"
        description="GitHub repositories under Scandrix governance."
        actions={
          <Button asChild variant="gradient">
            <Link href="/repositories/new">
              <Plus className="h-4 w-4" /> Onboard repository
            </Link>
          </Button>
        }
      />

      {error && (
        <Card className="border-destructive/30 bg-destructive/5">
          <CardHeader>
            <CardTitle className="text-destructive">Could not reach the API</CardTitle>
            <CardDescription>{error}</CardDescription>
          </CardHeader>
          <CardContent className="text-sm text-muted-foreground">
            Confirm the API is running at{' '}
            <code className="rounded bg-muted px-1 py-0.5 font-mono">
              {process.env.NEXT_PUBLIC_API_BASE_URL ?? 'http://localhost:4000'}
            </code>
            .
          </CardContent>
        </Card>
      )}

      {!error && repos.length === 0 && (
        <Card>
          <CardContent className="flex flex-col items-center justify-center px-4 py-16 text-center">
            <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-accent text-accent-foreground">
              <GitBranch className="h-6 w-6" />
            </div>
            <CardTitle className="text-lg">No repositories yet</CardTitle>
            <CardDescription className="mt-1 max-w-sm">
              Onboard your first GitHub repository to start scanning Sequelize models against your
              target databases.
            </CardDescription>
            <Button asChild variant="gradient" className="mt-5">
              <Link href="/repositories/new">
                <Plus className="h-4 w-4" /> Onboard repository
              </Link>
            </Button>
          </CardContent>
        </Card>
      )}

      {!error && repos.length > 0 && (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {repos.map((repo) => (
            <Link
              key={repo.id}
              href={`/repositories/${repo.id}`}
              className="group block"
            >
              <Card className="card-hover h-full overflow-hidden">
                <CardContent className="space-y-4 p-5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary transition-colors group-hover:bg-primary group-hover:text-primary-foreground">
                      <Database className="h-5 w-5" />
                    </div>
                    <Badge variant="outline">{repo.authProviderKind}</Badge>
                  </div>
                  <div className="space-y-1">
                    <div className="truncate text-base font-semibold leading-tight">
                      {repo.fullName}
                    </div>
                    {repo.description && (
                      <p className="line-clamp-2 text-xs text-muted-foreground">
                        {repo.description}
                      </p>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border/50 pt-3 text-xs text-muted-foreground">
                    <span className="inline-flex items-center gap-1">
                      <GitBranch className="h-3 w-3" /> {repo.defaultBranch}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Calendar className="h-3 w-3" />
                      {formatDate(repo.lastSyncedAt ?? repo.createdAt)}
                    </span>
                  </div>
                </CardContent>
              </Card>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

import { notFound } from 'next/navigation';
import { Calendar, GitBranch, KeyRound, Shield } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/page-header';
import { ScansTable } from '../../scans/scans-table';
import { RepositoryActions } from './repository-actions';
import { TargetDatabasesCard } from './target-databases-card';
import { RepoAssignmentCard } from './repo-assignment-card';
import { getCurrentUser, getRepository, listScans, listUsers } from '@/lib/api-client';
import { formatDate } from '@/lib/utils';

export const dynamic = 'force-dynamic';

export default async function RepositoryDetailPage({ params }: { params: { id: string } }) {
  let repo;
  try {
    repo = await getRepository(params.id);
  } catch {
    notFound();
  }

  const me = await getCurrentUser();
  const [scans, candidateUsers] = await Promise.all([
    listScans(params.id).catch(() => ({ items: [], total: 0 })),
    // Repo assignment is DEVOPS-only. The list call is gated server-side so
    // NORMAL users won't even hit it.
    me.role === 'DEVOPS'
      ? listUsers()
          .then((r) => r.items.filter((u) => u.role === 'NORMAL' && u.isActive))
          .catch(() => [])
      : Promise.resolve([]),
  ]);

  return (
    <div className="space-y-6">
      <PageHeader
        breadcrumbs={[{ label: 'Repositories', href: '/repositories' }, { label: repo.fullName }]}
        title={repo.fullName}
        description={repo.description ?? undefined}
        actions={<RepositoryActions repositoryId={repo.id} defaultBranch={repo.defaultBranch} />}
      />

      <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
        <DetailTile icon={GitBranch} label="Default branch" value={repo.defaultBranch} />
        <DetailTile
          icon={KeyRound}
          label="Auth provider"
          value={<Badge variant="outline">{repo.authProviderKind}</Badge>}
        />
        <DetailTile icon={Calendar} label="Last synced" value={formatDate(repo.lastSyncedAt)} />
        <DetailTile icon={Shield} label="Onboarded" value={formatDate(repo.createdAt)} />
      </div>

      {me.role === 'DEVOPS' && (
        <RepoAssignmentCard
          repoFullName={repo.fullName}
          assignedUsers={repo.assignedUsers.map((u) => ({
            id: u.id,
            email: u.email,
            displayName: u.displayName,
          }))}
          candidates={candidateUsers.map((u) => ({
            id: u.id,
            email: u.email,
            displayName: u.displayName,
          }))}
        />
      )}

      <TargetDatabasesCard repositoryId={repo.id} />

      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-lg font-semibold tracking-tight">Scan history</h2>
            <p className="text-xs text-muted-foreground">
              {scans.total === 0
                ? 'No scans yet — trigger one from the actions above.'
                : `${scans.total} scan(s) recorded.`}
            </p>
          </div>
        </div>
        {scans.items.length > 0 ? (
          <ScansTable rows={scans.items} />
        ) : (
          <Card>
            <CardContent className="py-10 text-center text-sm text-muted-foreground">
              No scans for this repository yet.
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  );
}

function DetailTile({
  icon: Icon,
  label,
  value,
}: {
  icon: typeof GitBranch;
  label: string;
  value: React.ReactNode;
}) {
  return (
    <div className="rounded-xl border border-border/70 bg-card p-4 shadow-soft">
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Icon className="h-3.5 w-3.5" />
        {label}
      </div>
      <div className="mt-1.5 text-sm font-medium text-foreground">{value}</div>
    </div>
  );
}

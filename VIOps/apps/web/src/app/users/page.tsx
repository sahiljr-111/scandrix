import { notFound } from 'next/navigation';
import { UsersRound } from 'lucide-react';
import { getCurrentUser, listRepositories, listUsers } from '@/lib/api-client';
import { UsersClient } from './users-client';

/**
 * DEVOPS-only user management. Lists users + lets DEVOPS create / edit /
 * promote / reset password / assign repos / reset TOTP.
 *
 * The CLI (`scandrix:users`) covers the same operations for emergency use.
 */
export default async function UsersPage() {
  const me = await getCurrentUser();
  if (me.role !== 'DEVOPS') notFound();

  const [{ items }, repos] = await Promise.all([
    listUsers(),
    listRepositories().then((r) => r.items),
  ]);

  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <div className="flex items-center gap-2">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl gradient-primary text-white shadow-sm">
            <UsersRound className="h-4 w-4" />
          </div>
          <h1 className="text-2xl font-semibold tracking-tight">Users</h1>
        </div>
        <p className="text-sm text-muted-foreground">
          Create accounts, change roles, assign repositories. Last DEVOPS is locked from
          demotion / deactivation.
        </p>
      </header>

      <UsersClient
        initialUsers={items}
        repos={repos.map((r) => ({ id: r.id, fullName: r.fullName }))}
        currentUserId={me.id}
      />
    </div>
  );
}

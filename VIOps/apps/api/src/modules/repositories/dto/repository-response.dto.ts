import type { Repository, User } from '@scandrix/db';
import type { RepositoryRecord, ISODateString, UUID } from '@scandrix/shared-types';

type RepositoryWithAssignments = Repository & {
  assignments?: Array<{
    user: Pick<User, 'id' | 'email' | 'displayName'>;
    assignedAt: Date;
  }>;
};

/**
 * Maps the Prisma row to the public API shape. Strips internal-only fields
 * (notably authCredentialRef stays in the DB but is never exposed externally).
 *
 * Phase 4 multi-assign: assignments come from the RepositoryAssignment join
 * table — a repo can have N users. The response shape flattens the join row
 * + nested user into a single object per assignee.
 */
export function toRepositoryResponse(row: RepositoryWithAssignments): RepositoryRecord {
  return {
    id: row.id as UUID,
    owner: row.owner,
    name: row.name,
    fullName: row.fullName,
    cloneUrl: row.cloneUrl,
    defaultBranch: row.defaultBranch,
    description: row.description ?? null,
    authProviderKind: row.authProviderKind,
    authCredentialRef: '[REDACTED]',
    assignedUsers: (row.assignments ?? []).map((a) => ({
      id: a.user.id as UUID,
      email: a.user.email,
      displayName: a.user.displayName,
      assignedAt: a.assignedAt.toISOString() as ISODateString,
    })),
    lastSyncedAt: (row.lastSyncedAt?.toISOString() ?? null) as ISODateString | null,
    createdAt: row.createdAt.toISOString() as ISODateString,
    updatedAt: row.updatedAt.toISOString() as ISODateString,
  };
}

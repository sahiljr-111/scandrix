import type { ISODateString, UUID } from './common.types.js';

export type GitHubAuthProviderKind = 'PAT' | 'GITHUB_APP';

export interface RepositoryRecord {
  id: UUID;
  owner: string;
  name: string;
  fullName: string;
  cloneUrl: string;
  defaultBranch: string;
  description: string | null;
  authProviderKind: GitHubAuthProviderKind;
  /** Opaque reference resolved by the auth provider; never the raw token. */
  authCredentialRef: string;
  /**
   * Phase 4 multi-assign: the set of users granted access to this repo.
   * Empty array = unassigned (visible only to DEVOPS). Replaces the old
   * single `assignedUser` field; the join table allows many users per repo.
   * `assignedAt` is the join-row timestamp so the UI can render order of
   * assignment if it ever needs to.
   */
  assignedUsers: Array<{
    id: UUID;
    email: string;
    displayName: string | null;
    assignedAt: ISODateString;
  }>;
  lastSyncedAt: ISODateString | null;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export interface OnboardRepositoryInput {
  /** GitHub URL or `owner/name` shorthand. */
  url: string;
  defaultBranch?: string;
  description?: string;
  authProviderKind?: GitHubAuthProviderKind;
  /** For PAT: the raw token. The API encrypts and stores it; client never sees it again. */
  patToken?: string;
}

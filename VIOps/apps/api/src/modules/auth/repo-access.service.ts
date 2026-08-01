import { ForbiddenException, Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import type { CurrentUser } from './decorators/current-user.decorator';

/**
 * Centralised repo-scope check used by every list and detail service.
 * DEVOPS sees everything; NORMAL users see only repos they have a
 * RepositoryAssignment row for (Phase 4 multi-assign — multiple users per
 * repo). Single source of truth so we don't sprinkle
 * `if (user.role === 'NORMAL' && ...)` checks across every service.
 */
@Injectable()
export class RepoAccessService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Throws ForbiddenException if the user is not allowed to access this repo.
   * DEVOPS always passes. Use in every service method that takes a
   * repositoryId before reading repo-scoped data.
   *
   * Implementation: a single SELECT against the composite-PK join table.
   * Cheap and indexed.
   */
  async authorize(user: CurrentUser, repositoryId: string): Promise<void> {
    if (user.role === 'DEVOPS') return;
    const row = await this.prisma.repositoryAssignment.findUnique({
      where: { repositoryId_userId: { repositoryId, userId: user.id } },
      select: { repositoryId: true },
    });
    // Use a generic "not found or no access" message to avoid leaking the
    // existence of a repo the user isn't allowed to see.
    if (!row) {
      throw new ForbiddenException('Repository not found or access denied.');
    }
  }

  /**
   * Returns the set of repo IDs the user is allowed to list / filter against.
   * For DEVOPS this returns `null` (a sentinel meaning "no filter — all
   * repos"). For NORMAL users this returns an array of their assigned repos.
   * Services pass it into Prisma `where: { repositoryId: { in: ids } }`.
   *
   * Returning `null` for DEVOPS avoids materialising the full id list on
   * every request — callers add the filter only when `ids !== null`.
   */
  async assignedRepoIds(user: CurrentUser): Promise<string[] | null> {
    if (user.role === 'DEVOPS') return null;
    const rows = await this.prisma.repositoryAssignment.findMany({
      where: { userId: user.id },
      select: { repositoryId: true },
    });
    return rows.map((r) => r.repositoryId);
  }
}

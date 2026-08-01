import { ForbiddenException } from '@nestjs/common';
import { RepoAccessService } from './repo-access.service';

/**
 * RepoAccessService is the single source of truth for "can this user see
 * this repo". Every list + detail endpoint pivots through here, so its
 * Phase 4 multi-assign correctness is critical.
 *
 * Each test covers a specific decision in the matrix:
 *   role × repo-assignment-status → allow / deny
 */

const DEVOPS_USER = { id: 'devops-1', email: 'd@cars24.com', role: 'DEVOPS' as const, totpEnabled: true };
const NORMAL_USER = { id: 'normal-1', email: 'n@cars24.com', role: 'NORMAL' as const, totpEnabled: false };

function makeService(opts: { joinRow?: object | null; assignedRepos?: string[] } = {}) {
  const prismaMock = {
    repositoryAssignment: {
      findUnique: jest.fn().mockResolvedValue(opts.joinRow ?? null),
      findMany: jest.fn().mockResolvedValue(
        (opts.assignedRepos ?? []).map((id) => ({ repositoryId: id })),
      ),
    },
  };
  return { service: new RepoAccessService(prismaMock as never), prismaMock };
}

describe('RepoAccessService.authorize', () => {
  it('DEVOPS passes without any DB lookup (perf + safety)', async () => {
    const { service, prismaMock } = makeService();
    await expect(service.authorize(DEVOPS_USER, 'any-repo-id')).resolves.toBeUndefined();
    expect(prismaMock.repositoryAssignment.findUnique).not.toHaveBeenCalled();
  });

  it('NORMAL with no assignment is 403', async () => {
    const { service } = makeService({ joinRow: null });
    await expect(service.authorize(NORMAL_USER, 'unassigned-repo')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('NORMAL with a join row passes', async () => {
    const { service } = makeService({ joinRow: { repositoryId: 'r-1' } });
    await expect(service.authorize(NORMAL_USER, 'r-1')).resolves.toBeUndefined();
  });

  it('uses composite PK lookup (cheap + indexed)', async () => {
    const { service, prismaMock } = makeService({ joinRow: { repositoryId: 'r-1' } });
    await service.authorize(NORMAL_USER, 'r-1');
    expect(prismaMock.repositoryAssignment.findUnique).toHaveBeenCalledWith({
      where: { repositoryId_userId: { repositoryId: 'r-1', userId: NORMAL_USER.id } },
      select: { repositoryId: true },
    });
  });
});

describe('RepoAccessService.assignedRepoIds', () => {
  it('DEVOPS returns null (no-filter sentinel, prevents materialising N ids)', async () => {
    const { service, prismaMock } = makeService();
    await expect(service.assignedRepoIds(DEVOPS_USER)).resolves.toBeNull();
    expect(prismaMock.repositoryAssignment.findMany).not.toHaveBeenCalled();
  });

  it('NORMAL returns flat array of repo ids', async () => {
    const { service } = makeService({ assignedRepos: ['r-1', 'r-2', 'r-3'] });
    await expect(service.assignedRepoIds(NORMAL_USER)).resolves.toEqual(['r-1', 'r-2', 'r-3']);
  });

  it('NORMAL with zero assignments returns empty array, not null', async () => {
    const { service } = makeService({ assignedRepos: [] });
    const result = await service.assignedRepoIds(NORMAL_USER);
    // The empty-vs-null distinction matters: callers use `null` as
    // "no filter, return everything", `[]` as "explicit zero matches".
    expect(result).toEqual([]);
    expect(result).not.toBeNull();
  });
});

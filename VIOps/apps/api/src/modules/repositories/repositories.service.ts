import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { Repository, User } from '@scandrix/db';
import { PrismaService } from '../../common/prisma/prisma.service';
import { GitHubService } from '../github/github.service';
import { CredentialStoreService } from '../credentials/credential-store.service';
import type { OnboardRepositoryDto } from './dto/onboard-repository.dto';

@Injectable()
export class RepositoriesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly github: GitHubService,
    private readonly credentials: CredentialStoreService,
  ) {}

  async onboard(input: OnboardRepositoryDto): Promise<Repository> {
    const parsed = this.github.parseRepositoryUrl(input.url);

    const authProviderKind = input.authProviderKind ?? 'PAT';
    if (authProviderKind === 'PAT' && !input.patToken) {
      throw new BadRequestException(
        'PAT token is required when authProviderKind is PAT.',
      );
    }
    if (authProviderKind === 'GITHUB_APP') {
      throw new BadRequestException(
        'GITHUB_APP auth is not yet enabled. Use PAT for Phase 1.',
      );
    }

    const credentialLabel = `repo:${parsed.fullName}:pat`;

    // Store the credential before creating the repo row, so the credential
    // always exists when the repo references it.
    await this.credentials.store(credentialLabel, input.patToken!);

    try {
      const repo = await this.prisma.repository.create({
        data: {
          owner: parsed.owner,
          name: parsed.name,
          fullName: parsed.fullName,
          cloneUrl: parsed.cloneUrl,
          defaultBranch: input.defaultBranch ?? 'main',
          description: input.description ?? null,
          authProviderKind,
          authCredentialRef: credentialLabel,
        },
      });
      return repo;
    } catch (err) {
      // Best-effort rollback of orphan credentials on unique-constraint violation.
      await this.credentials.delete(credentialLabel).catch(() => undefined);
      if (err instanceof Error && err.message.includes('Unique constraint')) {
        throw new BadRequestException(`Repository ${parsed.fullName} is already onboarded.`);
      }
      throw err;
    }
  }

  async list(
    allowedIds?: string[],
  ): Promise<
    Array<
      Repository & {
        assignments: Array<{
          user: Pick<User, 'id' | 'email' | 'displayName'>;
          assignedAt: Date;
        }>;
      }
    >
  > {
    // `undefined` = no filter (DEVOPS). Empty array = NORMAL user with zero
    // assignments — explicitly return zero rows rather than every repo.
    if (allowedIds && allowedIds.length === 0) return [];
    return this.prisma.repository.findMany({
      where: allowedIds ? { id: { in: allowedIds } } : undefined,
      orderBy: [{ owner: 'asc' }, { name: 'asc' }],
      include: {
        assignments: {
          include: { user: { select: { id: true, email: true, displayName: true } } },
          orderBy: { assignedAt: 'asc' },
        },
      },
    });
  }

  async findById(
    id: string,
  ): Promise<
    Repository & {
      assignments: Array<{
        user: Pick<User, 'id' | 'email' | 'displayName'>;
        assignedAt: Date;
      }>;
    }
  > {
    const repo = await this.prisma.repository.findUnique({
      where: { id },
      include: {
        assignments: {
          include: { user: { select: { id: true, email: true, displayName: true } } },
          orderBy: { assignedAt: 'asc' },
        },
      },
    });
    if (!repo) throw new NotFoundException(`Repository ${id} not found.`);
    return repo;
  }

  async remove(id: string): Promise<void> {
    const repo = await this.findById(id);
    await this.prisma.repository.delete({ where: { id } });
    await this.credentials.delete(repo.authCredentialRef).catch(() => undefined);
    await this.github
      .removeWorkspace(workspaceKeyFor(repo.id))
      .catch(() => undefined);
  }

  /**
   * Fetches the live list of remote branch heads for a repository. Backs the
   * scan-time branch dropdown. No persistence — branches drift fast and a
   * single `git ls-remote` is cheap (no GitHub REST quota).
   */
  async listBranches(id: string): Promise<Array<{ name: string; sha: string }>> {
    const repo = await this.findById(id);
    return this.github.listRemoteBranches({
      cloneUrl: repo.cloneUrl,
      authProviderKind: repo.authProviderKind,
      credentialRef: repo.authCredentialRef,
    });
  }
}

export function workspaceKeyFor(repoId: string): string {
  // Workspace folder per repo. The id keeps it unique even if two repos share a name.
  return repoId;
}

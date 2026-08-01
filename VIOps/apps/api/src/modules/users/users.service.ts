import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Request } from 'express';
import { PrismaService } from '../../common/prisma/prisma.service';
import { AuthService } from '../auth/auth.service';
import { AuditService } from '../audit/audit.service';

interface ActorContext {
  actorId: string;
  actorEmail: string;
  req?: Request;
}

/**
 * DEVOPS-only user management. The CLI exposes the same operations; both
 * code paths share this service so they audit identically.
 *
 * Defensive rules baked in:
 *   - You can't demote / deactivate / delete the last active DEVOPS.
 *   - Promoting a NORMAL user does NOT auto-enable TOTP — the new DEVOPS has
 *     to enroll on next login (the UI handles this via requiresEnrollment).
 *   - `delete` is a soft-deactivate (isActive=false). We never DROP a user
 *     row — audit history points at it via actorId.
 */
@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async list() {
    const rows = await this.prisma.user.findMany({
      orderBy: [{ isActive: 'desc' }, { email: 'asc' }],
      include: {
        repositoryAssignments: {
          include: { repository: { select: { id: true, fullName: true } } },
          orderBy: { assignedAt: 'asc' },
        },
      },
    });
    return rows.map((u) => ({
      id: u.id,
      email: u.email,
      role: u.role,
      displayName: u.displayName,
      isActive: u.isActive,
      totpEnabled: u.totpEnabled,
      lastLoginAt: u.lastLoginAt?.toISOString() ?? null,
      createdAt: u.createdAt.toISOString(),
      assignedRepositories: u.repositoryAssignments.map((a) => ({
        id: a.repository.id,
        fullName: a.repository.fullName,
      })),
    }));
  }

  async findOne(id: string) {
    const u = await this.prisma.user.findUnique({
      where: { id },
      include: {
        repositoryAssignments: {
          include: { repository: { select: { id: true, fullName: true } } },
          orderBy: { assignedAt: 'asc' },
        },
      },
    });
    if (!u) throw new NotFoundException('User not found.');
    return {
      id: u.id,
      email: u.email,
      role: u.role,
      displayName: u.displayName,
      isActive: u.isActive,
      totpEnabled: u.totpEnabled,
      lastLoginAt: u.lastLoginAt?.toISOString() ?? null,
      createdAt: u.createdAt.toISOString(),
      assignedRepositories: u.repositoryAssignments.map((a) => ({
        id: a.repository.id,
        fullName: a.repository.fullName,
      })),
    };
  }

  async create(
    input: {
      email: string;
      password: string;
      role: 'NORMAL' | 'DEVOPS';
      displayName?: string;
    },
    actor: ActorContext,
  ) {
    const passwordHash = await AuthService.hashPassword(input.password);
    const existing = await this.prisma.user.findUnique({
      where: { email: input.email.toLowerCase() },
    });
    if (existing) {
      throw new ConflictException('A user with that email already exists.');
    }
    const user = await this.prisma.user.create({
      data: {
        email: input.email.toLowerCase(),
        passwordHash,
        role: input.role,
        displayName: input.displayName ?? null,
        isActive: true,
      },
    });
    void this.audit.record({
      action: 'USER_CREATED',
      actorId: actor.actorId,
      actorEmail: actor.actorEmail,
      subjectType: 'USER',
      subjectId: user.id,
      payload: { email: user.email, role: user.role },
      req: actor.req,
    });
    return this.findOne(user.id);
  }

  async update(
    id: string,
    patch: { displayName?: string; isActive?: boolean },
    actor: ActorContext,
  ) {
    const target = await this.prisma.user.findUnique({ where: { id } });
    if (!target) throw new NotFoundException('User not found.');

    // Can't deactivate the last DEVOPS — including by self-deactivating.
    if (patch.isActive === false && target.role === 'DEVOPS' && target.isActive) {
      await this.assertNotLastDevops(target.id);
    }
    // Self-deactivation is a footgun; refuse it even with the lockout guard.
    if (patch.isActive === false && target.id === actor.actorId) {
      throw new BadRequestException('You cannot deactivate yourself.');
    }

    const updated = await this.prisma.user.update({
      where: { id: target.id },
      data: {
        displayName: patch.displayName ?? undefined,
        isActive: patch.isActive ?? undefined,
      },
    });
    if (patch.isActive === false && target.isActive) {
      void this.audit.record({
        action: 'USER_DEACTIVATED',
        actorId: actor.actorId,
        actorEmail: actor.actorEmail,
        subjectType: 'USER',
        subjectId: updated.id,
        payload: { email: updated.email },
        req: actor.req,
      });
    } else if (patch.isActive === true && !target.isActive) {
      void this.audit.record({
        action: 'USER_REACTIVATED',
        actorId: actor.actorId,
        actorEmail: actor.actorEmail,
        subjectType: 'USER',
        subjectId: updated.id,
        payload: { email: updated.email },
        req: actor.req,
      });
    } else if (patch.displayName !== undefined) {
      void this.audit.record({
        action: 'USER_PROFILE_UPDATED',
        actorId: actor.actorId,
        actorEmail: actor.actorEmail,
        subjectType: 'USER',
        subjectId: updated.id,
        payload: { displayName: updated.displayName },
        req: actor.req,
      });
    }
    return this.findOne(updated.id);
  }

  async changeRole(
    id: string,
    role: 'NORMAL' | 'DEVOPS',
    actor: ActorContext,
  ) {
    const target = await this.prisma.user.findUnique({ where: { id } });
    if (!target) throw new NotFoundException('User not found.');
    if (target.role === role) return this.findOne(target.id);

    // Demoting yourself or the last DEVOPS would lock the team out.
    if (target.role === 'DEVOPS' && role === 'NORMAL') {
      if (target.id === actor.actorId) {
        throw new BadRequestException('You cannot demote yourself.');
      }
      await this.assertNotLastDevops(target.id);
    }

    const updated = await this.prisma.user.update({
      where: { id: target.id },
      data: { role },
    });
    void this.audit.record({
      action: 'ROLE_CHANGED',
      actorId: actor.actorId,
      actorEmail: actor.actorEmail,
      subjectType: 'USER',
      subjectId: updated.id,
      payload: { email: updated.email, from: target.role, to: role },
      req: actor.req,
    });
    return this.findOne(updated.id);
  }

  async resetPassword(id: string, newPassword: string, actor: ActorContext) {
    const target = await this.prisma.user.findUnique({ where: { id } });
    if (!target) throw new NotFoundException('User not found.');
    const passwordHash = await AuthService.hashPassword(newPassword);
    await this.prisma.user.update({
      where: { id: target.id },
      data: { passwordHash },
    });
    void this.audit.record({
      action: 'USER_PASSWORD_RESET',
      actorId: actor.actorId,
      actorEmail: actor.actorEmail,
      subjectType: 'USER',
      subjectId: target.id,
      payload: { email: target.email },
      req: actor.req,
    });
    return { ok: true };
  }

  /**
   * Phase 4 multi-assign: idempotent assignment. The audit takes the SAFE
   * path of `upsert + check whether it was a create`: if two concurrent
   * "Add" clicks land, only one creates the row, only one audit event is
   * emitted. Without the upsert, a between-read-and-write race could leak
   * a unique-constraint error to the UI even though the desired state is
   * already correct.
   */
  async assignRepo(id: string, repoRef: string, actor: ActorContext) {
    const user = await this.prisma.user.findUnique({ where: { id } });
    if (!user) throw new NotFoundException('User not found.');
    const repo = await this.findRepo(repoRef);

    // Atomic INSERT IGNORE-style upsert. `createMany skipDuplicates` returns
    // a count: 1 when this call inserted the row, 0 when it was a no-op
    // because another concurrent request already inserted it.
    const result = await this.prisma.repositoryAssignment.createMany({
      data: [{ repositoryId: repo.id, userId: user.id, assignedById: actor.actorId }],
      skipDuplicates: true,
    });
    if (result.count > 0) {
      void this.audit.record({
        action: 'REPO_ASSIGNED',
        actorId: actor.actorId,
        actorEmail: actor.actorEmail,
        subjectType: 'REPO',
        subjectId: repo.id,
        payload: { repoFullName: repo.fullName, userId: user.id, userEmail: user.email },
        req: actor.req,
      });
    }
    return this.findOne(user.id);
  }

  /**
   * Removes a single (user, repo) assignment. The legacy CLI signature was
   * `unassign <repoRef>` which only worked under the single-owner model;
   * multi-assign requires we know WHICH user is being removed. Callers must
   * pass both `userId` (or null = remove all assignees for this repo, used
   * by the legacy CLI path) and `repoRef`.
   */
  async unassignRepo(
    repoRef: string,
    userId: string | null,
    actor: ActorContext,
  ) {
    const repo = await this.findRepo(repoRef);
    if (userId) {
      const deleted = await this.prisma.repositoryAssignment.deleteMany({
        where: { repositoryId: repo.id, userId },
      });
      if (deleted.count > 0) {
        void this.audit.record({
          action: 'REPO_UNASSIGNED',
          actorId: actor.actorId,
          actorEmail: actor.actorEmail,
          subjectType: 'REPO',
          subjectId: repo.id,
          payload: { repoFullName: repo.fullName, removedUserId: userId },
          req: actor.req,
        });
      }
    } else {
      // Legacy "clear all" — only used by the CLI's single-arg unassign.
      const before = await this.prisma.repositoryAssignment.findMany({
        where: { repositoryId: repo.id },
        select: { userId: true },
      });
      await this.prisma.repositoryAssignment.deleteMany({
        where: { repositoryId: repo.id },
      });
      if (before.length > 0) {
        void this.audit.record({
          action: 'REPO_UNASSIGNED',
          actorId: actor.actorId,
          actorEmail: actor.actorEmail,
          subjectType: 'REPO',
          subjectId: repo.id,
          payload: {
            repoFullName: repo.fullName,
            removedUserIds: before.map((b) => b.userId),
          },
          req: actor.req,
        });
      }
    }
    return { ok: true };
  }

  private async assertNotLastDevops(userId: string) {
    const otherDevopsCount = await this.prisma.user.count({
      where: { role: 'DEVOPS', isActive: true, id: { not: userId } },
    });
    if (otherDevopsCount === 0) {
      throw new ForbiddenException(
        'Refusing — this is the last active DEVOPS. Promote another user first.',
      );
    }
  }

  private async findRepo(ref: string) {
    const byId = await this.prisma.repository.findUnique({ where: { id: ref } });
    if (byId) return byId;
    const byFullName = await this.prisma.repository.findUnique({
      where: { fullName: ref },
    });
    if (byFullName) return byFullName;
    throw new NotFoundException(`Repository not found: ${ref}`);
  }
}

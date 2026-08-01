import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { DbEnvironment, TargetDatabase } from '@scandrix/db';
import { testConnection } from '@scandrix/mysql-inspector';
import { PrismaService } from '../../common/prisma/prisma.service';
import { CredentialStoreService } from '../credentials/credential-store.service';
import { RepositoriesService } from '../repositories/repositories.service';
import { QueueProducerService } from '../queue/queue-producer.service';
import type { CreateDatabaseDto, UpdateDatabaseDto } from './dto/onboard-target-db.dto';
import type { TestConnectionDto } from './dto/test-connection.dto';

function nullableText(value: string | null | undefined): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Global database-connection registry. Connections are no longer owned by a
 * single repository — they live in their own section, are environment-tagged,
 * and repositories attach the ones they need (many-to-many).
 */
@Injectable()
export class TargetDatabasesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly credentials: CredentialStoreService,
    private readonly repos: RepositoriesService,
    private readonly queue: QueueProducerService,
  ) {}

  // ---- Global registry CRUD --------------------------------------------

  async create(input: CreateDatabaseDto): Promise<TargetDatabase> {
    const environment = input.environment;
    const existing = await this.prisma.targetDatabase.findUnique({
      where: { label_environment: { label: input.label, environment } },
    });
    if (existing) {
      throw new BadRequestException(
        `A database labelled '${input.label}' already exists in ${environment}.`,
      );
    }

    // Create the row first so we can key the credential by its stable id.
    const row = await this.prisma.targetDatabase.create({
      data: {
        label: input.label,
        environment,
        host: input.host,
        port: input.port,
        username: input.username,
        databaseName: input.databaseName,
        passwordRef: '',
        notes: input.notes ?? null,
        awsRegion: nullableText(input.awsRegion) ?? null,
        rdsResourceType: input.rdsResourceType ?? null,
        rdsDbInstanceIdentifier: nullableText(input.rdsDbInstanceIdentifier) ?? null,
        rdsDbClusterIdentifier: nullableText(input.rdsDbClusterIdentifier) ?? null,
        rdsInstanceIdentifierForHealth:
          nullableText(input.rdsInstanceIdentifierForHealth) ?? null,
      },
    });

    const credentialLabel = `target-db:${row.id}`;
    try {
      await this.credentials.store(credentialLabel, input.password);
      return await this.prisma.targetDatabase.update({
        where: { id: row.id },
        data: { passwordRef: credentialLabel },
      });
    } catch (err) {
      // Roll back the half-created row + any credential we stored.
      await this.credentials.delete(credentialLabel).catch(() => undefined);
      await this.prisma.targetDatabase.delete({ where: { id: row.id } }).catch(() => undefined);
      throw err;
    }
  }

  async update(id: string, input: UpdateDatabaseDto): Promise<TargetDatabase> {
    const row = await this.findById(id);

    // If label/environment change, make sure we don't collide with another row.
    const nextLabel = input.label ?? row.label;
    const nextEnv = input.environment ?? row.environment;
    if (nextLabel !== row.label || nextEnv !== row.environment) {
      const clash = await this.prisma.targetDatabase.findUnique({
        where: { label_environment: { label: nextLabel, environment: nextEnv } },
      });
      if (clash && clash.id !== id) {
        throw new BadRequestException(
          `A database labelled '${nextLabel}' already exists in ${nextEnv}.`,
        );
      }
    }

    if (input.password) {
      await this.credentials.store(row.passwordRef, input.password);
    }

    return this.prisma.targetDatabase.update({
      where: { id },
      data: {
        label: input.label ?? undefined,
        environment: input.environment ?? undefined,
        host: input.host ?? undefined,
        port: input.port ?? undefined,
        username: input.username ?? undefined,
        databaseName: input.databaseName ?? undefined,
        notes: input.notes === undefined ? undefined : input.notes,
        awsRegion: nullableText(input.awsRegion),
        rdsResourceType: input.rdsResourceType === undefined ? undefined : input.rdsResourceType,
        rdsDbInstanceIdentifier: nullableText(input.rdsDbInstanceIdentifier),
        rdsDbClusterIdentifier: nullableText(input.rdsDbClusterIdentifier),
        rdsInstanceIdentifierForHealth: nullableText(input.rdsInstanceIdentifierForHealth),
      },
    });
  }

  async list(
    environment?: DbEnvironment,
    /**
     * When set, only return DBs attached to at least one of these repositories.
     * Used to scope the Databases registry list for NORMAL users to the DBs
     * their assigned repos use; DEVOPS passes `undefined` to see the whole
     * registry. Empty array = explicit zero results.
     */
    allowedRepoIds?: string[],
  ): Promise<TargetDatabase[]> {
    if (allowedRepoIds && allowedRepoIds.length === 0) return [];
    return this.prisma.targetDatabase.findMany({
      where: {
        ...(environment ? { environment } : {}),
        ...(allowedRepoIds
          ? {
              repositories: {
                some: { repositoryId: { in: allowedRepoIds } },
              },
            }
          : {}),
      },
      orderBy: [{ environment: 'asc' }, { label: 'asc' }],
    });
  }

  /**
   * Used by `GET /databases/:id` to gate non-DEVOPS visibility: a normal user
   * may load a database row only if it is currently attached to one of the
   * repos they're assigned to. Phase 4 multi-assign: checks the join table
   * (`assignments.some`) rather than the old single-owner column.
   */
  async isAttachedToAssignedRepo(userId: string, databaseId: string): Promise<boolean> {
    const join = await this.prisma.repositoryDatabase.findFirst({
      where: {
        targetDatabaseId: databaseId,
        repository: { assignments: { some: { userId } } },
      },
      select: { repositoryId: true },
    });
    return join !== null;
  }

  async findById(id: string): Promise<TargetDatabase> {
    const row = await this.prisma.targetDatabase.findUnique({ where: { id } });
    if (!row) throw new NotFoundException(`Database ${id} not found.`);
    return row;
  }

  async remove(id: string): Promise<void> {
    const td = await this.findById(id);
    // Cascade clears RepositoryDatabase joins + snapshots.
    await this.prisma.targetDatabase.delete({ where: { id: td.id } });
    await this.credentials.delete(td.passwordRef).catch(() => undefined);
  }

  // ---- Repository attachment (many-to-many) ----------------------------

  async listForRepository(repositoryId: string): Promise<TargetDatabase[]> {
    await this.repos.findById(repositoryId);
    const joins = await this.prisma.repositoryDatabase.findMany({
      where: { repositoryId },
      include: { targetDatabase: true },
      orderBy: { createdAt: 'asc' },
    });
    return joins.map((j) => j.targetDatabase);
  }

  async attach(repositoryId: string, targetDatabaseId: string): Promise<void> {
    await this.repos.findById(repositoryId);
    await this.findById(targetDatabaseId);
    await this.prisma.repositoryDatabase.upsert({
      where: { repositoryId_targetDatabaseId: { repositoryId, targetDatabaseId } },
      create: { repositoryId, targetDatabaseId },
      update: {},
    });
  }

  async detach(repositoryId: string, targetDatabaseId: string): Promise<void> {
    await this.prisma.repositoryDatabase.deleteMany({
      where: { repositoryId, targetDatabaseId },
    });
  }

  // ---- Connection test + inspection ------------------------------------

  /**
   * Attempts a real connection to verify credentials/network/permissions before
   * the user commits to onboarding. Read-only; runs only SELECT VERSION().
   */
  async testConnection(
    input: TestConnectionDto,
  ): Promise<{ ok: boolean; serverVersion?: string; message?: string }> {
    try {
      const version = await testConnection({
        host: input.host,
        port: input.port,
        user: input.username,
        password: input.password,
        database: input.databaseName,
      });
      return { ok: true, serverVersion: version };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : 'Connection failed.' };
    }
  }

  /**
   * Creates a snapshot row in QUEUED state and enqueues an inspect job.
   * Called by the worker at end-of-parse per attached DB, and by the manual
   * "re-fetch schema" button in the Databases section.
   */
  async triggerInspection(targetDbId: string, scanId: string | null) {
    const td = await this.findById(targetDbId);
    const snapshot = await this.prisma.dbSchemaSnapshot.create({
      data: { targetDbId: td.id, scanId, status: 'QUEUED' },
    });
    try {
      await this.queue.enqueueInspect({ snapshotId: snapshot.id, scanId });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to enqueue inspect job.';
      await this.prisma.dbSchemaSnapshot.update({
        where: { id: snapshot.id },
        data: { status: 'FAILED', errorMessage: message, completedAt: new Date() },
      });
      throw err;
    }
    return snapshot;
  }
}

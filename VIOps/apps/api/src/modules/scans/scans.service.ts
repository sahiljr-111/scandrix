import { Injectable, Logger, NotFoundException, OnApplicationBootstrap } from '@nestjs/common';
import type { Scan } from '@scandrix/db';
import { PrismaService } from '../../common/prisma/prisma.service';
import { RepositoriesService } from '../repositories/repositories.service';
import { QueueProducerService } from '../queue/queue-producer.service';
import type { CreateScanDto } from './dto/create-scan.dto';

@Injectable()
export class ScansService implements OnApplicationBootstrap {
  private readonly logger = new Logger(ScansService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly repos: RepositoriesService,
    private readonly queue: QueueProducerService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    // Heal anything left in QUEUED across restarts — typically caused by API
    // crashing or failing to enqueue between the DB insert and Redis push.
    const { failed } = await this.failOrphanedQueued().catch((err) => {
      this.logger.warn({ err }, 'Orphan-scan cleanup failed; continuing boot.');
      return { failed: 0 };
    });
    if (failed > 0) {
      this.logger.log(`Marked ${failed} orphaned QUEUED scan(s) as FAILED on boot.`);
    }
  }

  async create(input: CreateScanDto): Promise<Scan> {
    const repo = await this.repos.findById(input.repositoryId);
    const branch = input.branch ?? repo.defaultBranch;

    // NOTE: `environment` column still exists on the Scan model but is no
    // longer used to filter which DBs a scan inspects. The worker now scans
    // every database attached to the repo — whatever's attached determines
    // the scope. Column kept (defaults to STAGING) to avoid a migration; can
    // be dropped later if we want to clean up.
    const scan = await this.prisma.scan.create({
      data: {
        repositoryId: repo.id,
        branch,
        trigger: input.trigger ?? 'MANUAL',
        status: 'QUEUED',
      },
    });

    // If enqueue fails (Redis down, malformed jobId, etc.) we must NOT leave the
    // scan row in QUEUED — it would never progress and clutter scan history.
    // Mark it FAILED with the error so it's visible and auditable.
    try {
      await this.queue.enqueueClone({ scanId: scan.id, repositoryId: repo.id });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to enqueue scan.';
      await this.prisma.scan.update({
        where: { id: scan.id },
        data: { status: 'FAILED', errorMessage: message, completedAt: new Date() },
      });
      throw err;
    }

    return scan;
  }

  /**
   * One-shot cleanup for scans stuck in QUEUED with no corresponding active
   * BullMQ job (typically orphaned by an API crash between DB insert and
   * Redis enqueue). Idempotent. Called via DELETE /scans/orphaned.
   */
  async failOrphanedQueued(): Promise<{ failed: number }> {
    // Anything older than 5 minutes that's still QUEUED is almost certainly an orphan.
    const cutoff = new Date(Date.now() - 5 * 60 * 1000);
    const result = await this.prisma.scan.updateMany({
      where: { status: 'QUEUED', createdAt: { lt: cutoff } },
      data: {
        status: 'FAILED',
        errorMessage: 'Orphaned: scan was queued but never enqueued to Redis.',
        completedAt: new Date(),
      },
    });
    return { failed: result.count };
  }

  async list(repositoryId?: string): Promise<Scan[]> {
    return this.prisma.scan.findMany({
      where: repositoryId ? { repositoryId } : undefined,
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
  }

  /**
   * Lists scans across multiple repositories — used by the global Scans page
   * to scope normal users to their assigned repos. `null` = no filter
   * (DEVOPS sees everything). Empty array = explicit zero results.
   */
  async listForRepos(repositoryIds: string[] | null): Promise<Scan[]> {
    if (repositoryIds && repositoryIds.length === 0) return [];
    return this.prisma.scan.findMany({
      where: repositoryIds ? { repositoryId: { in: repositoryIds } } : undefined,
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
  }

  /**
   * Cheap pointer lookup used by access checks (resolves repositoryId from
   * scanId before authorizing). Avoid the heavy `findDetail` include here.
   */
  async findById(id: string): Promise<Scan> {
    const row = await this.prisma.scan.findUnique({ where: { id } });
    if (!row) throw new NotFoundException(`Scan ${id} not found.`);
    return row;
  }

  /**
   * Deletes a scan and everything cascade-owned by it: services, parsed
   * models, scan logs, the drift report + findings, query analysis +
   * findings, optimization reports + findings. Snapshots survive — their
   * `scanId` is set to NULL because snapshots belong to a target DB and
   * are referenced by the live Query Analyzer (latest-snapshot lookup).
   */
  async delete(id: string): Promise<void> {
    const exists = await this.prisma.scan.findUnique({ where: { id }, select: { id: true } });
    if (!exists) throw new NotFoundException(`Scan ${id} not found.`);
    await this.prisma.scan.delete({ where: { id } });
  }

  async findDetail(id: string) {
    const scan = await this.prisma.scan.findUnique({
      where: { id },
      include: {
        services: {
          orderBy: { relativePath: 'asc' },
          include: {
            models: {
              orderBy: { modelName: 'asc' },
              include: {
                columns: { orderBy: { fieldName: 'asc' } },
                indexes: { orderBy: { name: 'asc' } },
              },
            },
          },
        },
      },
    });
    if (!scan) throw new NotFoundException(`Scan ${id} not found.`);
    return scan;
  }

  async tailLogs(scanId: string, limit = 200) {
    return this.prisma.scanLog.findMany({
      where: { scanId },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });
  }

  async checkPipelineCompleted(scanId: string, status: string): Promise<boolean> {
    if (status !== 'COMPLETED') return false;

    // Check if there are any non-terminal snapshots
    const pendingSnapshots = await this.prisma.dbSchemaSnapshot.count({
      where: { scanId, status: { in: ['QUEUED', 'INSPECTING'] } },
    });
    if (pendingSnapshots > 0) return false;

    // Check if there are any non-terminal drift reports
    const pendingDrifts = await this.prisma.driftReport.count({
      where: { scanId, status: { in: ['QUEUED', 'RUNNING'] } },
    });
    if (pendingDrifts > 0) return false;

    // Check if there are any non-terminal query analyses
    const pendingAnalyses = await this.prisma.queryAnalysis.count({
      where: { scanId, status: { in: ['QUEUED', 'RUNNING'] } },
    });
    if (pendingAnalyses > 0) return false;

    // Check if there are any non-terminal optimization reports
    const pendingOptimizations = await this.prisma.optimizationReport.count({
      where: { scanId, status: { in: ['QUEUED', 'RUNNING'] } },
    });
    if (pendingOptimizations > 0) return false;

    return true;
  }
}

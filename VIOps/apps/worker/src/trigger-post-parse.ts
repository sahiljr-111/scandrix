import { Queue, type ConnectionOptions } from 'bullmq';
import type { PrismaClient } from '@scandrix/db';
import type { Logger } from '@scandrix/logger';
import {
  JOB_DEFAULTS,
  QUEUE_NAMES,
  type AnalyzeJobPayload,
  type InspectJobPayload,
} from '@scandrix/shared-types';

/**
 * Called by parse / scan processors when a scan transitions to COMPLETED.
 *
 * Two side-quests fan out from here:
 *   1. DB inspection — one snapshot per onboarded TargetDatabase, which
 *      then chains into a drift report.
 *   2. Query analysis — exactly one analysis row per scan; the worker walks
 *      the cloned workspace looking for SQL-injection / dangerous-query
 *      patterns.
 *
 * Each side-quest is independent. A failure in one does not block the other.
 */
export async function triggerPostParseJobs(args: {
  connection: ConnectionOptions;
  prisma: PrismaClient;
  log: Logger;
  scanId: string;
}): Promise<{ inspectionsEnqueued: number; analysisEnqueued: boolean }> {
  const { connection, prisma, log, scanId } = args;

  const scan = await prisma.scan.findUnique({
    where: { id: scanId },
    include: {
      repository: {
        include: { databases: { include: { targetDatabase: true } } },
      },
    },
  });
  if (!scan) return { inspectionsEnqueued: 0, analysisEnqueued: false };

  const inspectionsEnqueued = await enqueueInspections(connection, prisma, log, scan);
  const analysisEnqueued = await enqueueAnalysis(connection, prisma, log, scanId);

  log.info(
    { scanId, inspections: inspectionsEnqueued, analysis: analysisEnqueued },
    'Triggered post-parse jobs for scan.',
  );
  return { inspectionsEnqueued, analysisEnqueued };
}

async function enqueueInspections(
  connection: ConnectionOptions,
  prisma: PrismaClient,
  log: Logger,
  scan: NonNullable<Awaited<ReturnType<typeof findScan>>>,
): Promise<number> {
  // Inspect every database currently attached to the repo. The env tag on
  // each connection is metadata for the user (organizing the Databases
  // section); scope is decided by what's attached, not by a scan-time
  // selector. Switch environments by detach/re-attach.
  const targets = scan.repository.databases.map((rd) => rd.targetDatabase);
  if (targets.length === 0) return 0;

  // Build the list of tables this scan's codebase actually uses. The inspector
  // narrows INFORMATION_SCHEMA reads to these, avoiding the multi-thousand-
  // table sweep that pressured "Too many connections" on shared RDS and threw
  // away >90% of its results in drift/optimization downstream.
  //
  // Empty list (e.g. a repo with no Sequelize models) falls back to full inspect
  // so onboarding flows that haven't parsed anything yet still see something.
  const modelRows = await prisma.sequelizeModel.findMany({
    where: { service: { scanId: scan.id } },
    select: { tableName: true },
  });
  const tableFilter = Array.from(
    new Set(modelRows.map((m) => m.tableName).filter((t): t is string => !!t && t.length > 0)),
  );

  const inspectQueue = new Queue<InspectJobPayload>(QUEUE_NAMES.DB_INSPECT, { connection });

  let enqueued = 0;
  try {
    for (const td of targets) {
      const snapshot = await prisma.dbSchemaSnapshot.create({
        data: { targetDbId: td.id, scanId: scan.id, status: 'QUEUED' },
      });
      try {
        await inspectQueue.add(
          'inspect',
          {
            snapshotId: snapshot.id,
            scanId: scan.id,
            tableFilter: tableFilter.length > 0 ? tableFilter : undefined,
          },
          { ...JOB_DEFAULTS, jobId: `inspect-${snapshot.id}` },
        );
        enqueued++;
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Failed to enqueue inspect job.';
        log.error({ err, snapshotId: snapshot.id, scanId: scan.id }, 'Failed to enqueue inspection');
        await prisma.dbSchemaSnapshot
          .update({
            where: { id: snapshot.id },
            data: { status: 'FAILED', errorMessage: message, completedAt: new Date() },
          })
          .catch(() => undefined);
      }
    }
  } finally {
    await inspectQueue.close();
  }
  return enqueued;
}

async function enqueueAnalysis(
  connection: ConnectionOptions,
  prisma: PrismaClient,
  log: Logger,
  scanId: string,
): Promise<boolean> {
  // One analysis row per scan (unique constraint). Use upsert so re-trigger
  // on a retry doesn't violate the unique index.
  const analysis = await prisma.queryAnalysis.upsert({
    where: { scanId },
    create: { scanId, status: 'QUEUED' },
    update: {
      status: 'QUEUED',
      errorMessage: null,
      findingsTotal: 0,
      bySeverity: undefined,
      byCategory: undefined,
      filesAnalyzed: 0,
      filesSkipped: 0,
      startedAt: null,
      completedAt: null,
    },
  });

  const analyzeQueue = new Queue<AnalyzeJobPayload>(QUEUE_NAMES.QUERY_ANALYZE, { connection });
  try {
    await analyzeQueue.add(
      'analyze',
      { analysisId: analysis.id, scanId },
      { ...JOB_DEFAULTS, jobId: `analyze-${analysis.id}` },
    );
    return true;
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to enqueue analyze job.';
    log.error({ err, analysisId: analysis.id, scanId }, 'Failed to enqueue query analysis');
    await prisma.queryAnalysis
      .update({
        where: { id: analysis.id },
        data: { status: 'FAILED', errorMessage: message, completedAt: new Date() },
      })
      .catch(() => undefined);
    return false;
  } finally {
    await analyzeQueue.close();
  }
}

// Helper purely for the typed `scan` parameter — no runtime use.
function findScan(prisma: PrismaClient, scanId: string) {
  return prisma.scan.findUnique({
    where: { id: scanId },
    include: {
      repository: {
        include: { databases: { include: { targetDatabase: true } } },
      },
    },
  });
}

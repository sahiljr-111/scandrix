import { Worker, type ConnectionOptions } from 'bullmq';
import type { Prisma, PrismaClient } from '@scandrix/db';
import type { Logger } from '@scandrix/logger';
import {
  extractQueryColumns,
  runOptimization,
  type OptimizationFindingOutput,
} from '@scandrix/optimization-engine';
import {
  QUEUE_NAMES,
  type InspectedColumn,
  type InspectedIndex,
  type InspectedIndexColumn,
  type InspectedTable,
  type InspectionResult,
  type NormalizedDataType,
  type OptimizeJobPayload,
} from '@scandrix/shared-types';
import { makeScanLogger } from '../scan-log.js';

type JsonIn = Prisma.InputJsonValue;

export interface StartArgs {
  connection: ConnectionOptions;
  prisma: PrismaClient;
  log: Logger;
}

/**
 * Builds the optimization report for a scan/snapshot pair:
 *   1. Rehydrate the DB snapshot from rows (Phase 2 inspector persisted it).
 *   2. Walk the cloned workspace and extract query column references.
 *   3. Run the optimization engine — index advisor + schema optimizer + scoring.
 *   4. Persist findings + scores.
 *
 * Idempotent on retry: clears prior findings for this report before writing.
 */
export function startOptimizeWorker({ connection, prisma, log }: StartArgs): Worker<OptimizeJobPayload> {
  void connection;
  const worker = new Worker<OptimizeJobPayload>(
    QUEUE_NAMES.OPTIMIZE,
    async (job) => {
      const report = await prisma.optimizationReport.findUnique({
        where: { id: job.data.reportId },
        include: { snapshot: { include: { targetDb: true } }, scan: true },
      });
      if (!report) throw new Error(`Optimization report ${job.data.reportId} not found.`);
      if (!report.scan.workspacePath) {
        throw new Error(`Scan ${report.scanId} has no workspacePath — clone missing.`);
      }

      const scanLog = makeScanLogger({ prisma, scanId: report.scanId, base: log });

      await prisma.optimizationReport.update({
        where: { id: report.id },
        data: { status: 'RUNNING', startedAt: new Date() },
      });
      await scanLog.log('info', `Running optimization for ${report.snapshot.targetDb.label}`);

      const snapshot = await rehydrateInspectionResult(prisma, report.snapshotId);

      // Build model-name → table-name map so workspace extractor can resolve
      // `User.findAll(...)` to the actual table the model points at.
      const modelToTable = await loadModelToTableMap(prisma, report.scanId);

      const queryColumns = await extractQueryColumns({
        rootDir: report.scan.workspacePath,
        modelToTable,
      });

      const result = runOptimization({ snapshot, queryColumns });

      // Replace prior findings (re-runs are idempotent per report).
      await prisma.optimizationFinding.deleteMany({ where: { reportId: report.id } });

      if (result.findings.length > 0) {
        const chunkSize = 500;
        for (let i = 0; i < result.findings.length; i += chunkSize) {
          const chunk = result.findings.slice(i, i + chunkSize);
          await prisma.optimizationFinding.createMany({
            data: chunk.map(toRow(report.id)),
          });
        }
      }

      await prisma.optimizationReport.update({
        where: { id: report.id },
        data: {
          status: 'COMPLETED',
          completedAt: new Date(),
          healthScore: result.scores.healthScore,
          indexingScore: result.scores.indexingScore,
          optimizationScore: result.scores.optimizationScore,
          findingsTotal: result.findings.length,
          bySeverity: result.counts.bySeverity as unknown as JsonIn,
          byCategory: result.counts.byCategory as unknown as JsonIn,
          byArea: result.counts.byArea as unknown as JsonIn,
          queryCallSites: queryColumns.length,
        },
      });

      await scanLog.log(
        'info',
        `Optimization complete: ${result.findings.length} finding(s). ` +
          `Health=${result.scores.healthScore} ` +
          `Indexing=${result.scores.indexingScore} ` +
          `Schema=${result.scores.optimizationScore}`,
      );
    },
    {
      connection,
      concurrency: 2,
      // Workspace walking + per-table queries can exceed 30s on big repos.
      lockDuration: 5 * 60 * 1000,
      stalledInterval: 30 * 1000,
    },
  );

  worker.on('failed', async (job, err) => {
    log.error({ err, jobId: job?.id }, 'Optimize job failed');
    const reportId = job?.data?.reportId;
    if (!reportId) return;
    if (job && job.attemptsMade < (job.opts.attempts ?? 1)) return;
    await prisma.optimizationReport
      .update({
        where: { id: reportId },
        data: { status: 'FAILED', errorMessage: err.message, completedAt: new Date() },
      })
      .catch(() => undefined);
  });

  return worker;
}

function toRow(reportId: string) {
  return (f: OptimizationFindingOutput) => ({
    reportId,
    severity: f.severity,
    area: f.area,
    category: f.category,
    tableName: f.tableName,
    columnName: f.columnName,
    indexName: f.indexName,
    // Prisma nullable Json columns: pass `undefined`, not literal `null`.
    columns: (f.columns ?? undefined) as JsonIn | undefined,
    details: (f.details ?? undefined) as JsonIn | undefined,
    impactEstimate: (f.impactEstimate ?? undefined) as JsonIn | undefined,
    message: f.message,
    recommendation: f.recommendation,
    suggestedSql: f.suggestedSql,
  });
}

async function loadModelToTableMap(
  prisma: PrismaClient,
  scanId: string,
): Promise<Map<string, string>> {
  const models = await prisma.sequelizeModel.findMany({
    where: { service: { scanId } },
    select: { modelName: true, tableName: true },
  });
  const map = new Map<string, string>();
  for (const m of models) map.set(m.modelName, m.tableName);
  return map;
}

async function rehydrateInspectionResult(
  prisma: PrismaClient,
  snapshotId: string,
): Promise<InspectionResult> {
  const snap = await prisma.dbSchemaSnapshot.findUnique({
    where: { id: snapshotId },
    include: {
      targetDb: true,
      tables: { include: { columns: true, indexes: true } },
    },
  });
  if (!snap) throw new Error(`Snapshot ${snapshotId} not found.`);

  const tables: InspectedTable[] = snap.tables.map((t) => ({
    schemaName: t.schemaName,
    tableName: t.tableName,
    engine: t.engine,
    charset: t.charset,
    collation: t.collation,
    rowCount: t.rowCount !== null ? Number(t.rowCount) : null,
    dataSizeBytes: t.dataSizeBytes !== null ? Number(t.dataSizeBytes) : null,
    comment: t.comment,
    columns: t.columns.map<InspectedColumn>((c) => ({
      columnName: c.columnName,
      ordinalPosition: c.ordinalPosition,
      dataType: c.dataType,
      columnType: c.columnType,
      normalizedType: c.normalizedType as unknown as NormalizedDataType,
      isNullable: c.isNullable,
      columnDefault: c.columnDefault,
      charset: c.charset,
      collation: c.collation,
      isPrimaryKey: c.isPrimaryKey,
      isUnique: c.isUnique,
      extra: c.extra,
      comment: c.comment,
    })),
    indexes: t.indexes.map<InspectedIndex>((i) => ({
      indexName: i.indexName,
      isUnique: i.isUnique,
      isPrimary: i.isPrimary,
      indexType: i.indexType,
      columns: i.columns as unknown as InspectedIndexColumn[],
    })),
  }));

  return {
    databaseName: snap.targetDb.databaseName,
    serverVersion: snap.serverVersion ?? 'unknown',
    defaultCharset: snap.defaultCharset ?? '',
    defaultCollation: snap.defaultCollation ?? '',
    tables,
    startedAt: (snap.startedAt?.toISOString() ?? new Date().toISOString()) as InspectionResult['startedAt'],
    completedAt: (snap.completedAt?.toISOString() ?? new Date().toISOString()) as InspectionResult['completedAt'],
  };
}

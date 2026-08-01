import { Worker, type ConnectionOptions } from 'bullmq';
import { detectDrift } from '@scandrix/drift-engine';
import type { Prisma, PrismaClient } from '@scandrix/db';
import type { Logger } from '@scandrix/logger';
import {
  QUEUE_NAMES,
  type DriftJobPayload,
  type DriftSeverity,
  type DriftSeverityCount,
  type InspectedColumn,
  type InspectedIndex,
  type InspectedIndexColumn,
  type InspectedTable,
  type InspectionResult,
  type NormalizedDataType,
  type ParsedColumn,
  type ParsedIndex,
  type ParsedSequelizeModel,
} from '@scandrix/shared-types';
import { makeScanLogger } from '../scan-log.js';

type JsonIn = Prisma.InputJsonValue;

export interface StartArgs {
  connection: ConnectionOptions;
  prisma: PrismaClient;
  log: Logger;
}

const ZERO_COUNTS: DriftSeverityCount = {
  CRITICAL: 0,
  HIGH: 0,
  MEDIUM: 0,
  LOW: 0,
  INFO: 0,
};

/**
 * Runs the drift engine against a scan's parsed models and a snapshot's
 * inspected DB schema. Both sides are reconstructed from DB rows; we never
 * keep the in-memory inspection result beyond the inspect job.
 */
export function startDriftWorker({ connection, prisma, log }: StartArgs): Worker<DriftJobPayload> {
  const worker = new Worker<DriftJobPayload>(
    QUEUE_NAMES.DRIFT_DETECT,
    async (job) => {
      const report = await prisma.driftReport.findUnique({
        where: { id: job.data.reportId },
        include: { scan: true },
      });
      if (!report) throw new Error(`Drift report ${job.data.reportId} not found.`);

      const scanLog = makeScanLogger({ prisma, scanId: report.scanId, base: log });
      await prisma.driftReport.update({
        where: { id: report.id },
        data: { status: 'RUNNING', startedAt: new Date() },
      });

      // Rehydrate the parsed models from DB rows (Phase 1 already persisted them).
      const models = await loadParsedModels(prisma, report.scanId);
      // Presence-based: union the tables of EVERY completed snapshot for this
      // scan (one per attached DB in the environment). A model's table is only
      // "missing" when absent from this union — never just because it lives in
      // a different attached DB.
      const { snapshot, snapshotCount } = await loadMergedInspectionResult(prisma, report.scanId);

      await scanLog.log(
        'info',
        `Running drift detection: ${models.length} model(s) vs ${snapshot.tables.length} table(s) across ${snapshotCount} database(s).`,
      );

      const findings = detectDrift({ models, snapshot });
      const counts = countBySeverity(findings);

      // Replace any prior findings (re-runs are idempotent per report).
      await prisma.driftFinding.deleteMany({ where: { reportId: report.id } });

      if (findings.length > 0) {
        await prisma.driftFinding.createMany({
          data: findings.map((f) => ({
            reportId: report.id,
            severity: f.severity,
            category: f.category,
            modelName: f.modelName,
            tableName: f.tableName,
            columnName: f.columnName,
            indexName: f.indexName,
            // Prisma nullable Json columns reject literal `null` — use
            // `undefined` to leave the column at its default (DB NULL).
            modelValue: (f.modelValue ?? undefined) as JsonIn | undefined,
            dbValue: (f.dbValue ?? undefined) as JsonIn | undefined,
            message: f.message,
            recommendation: f.recommendation,
          })),
        });
      }

      await prisma.driftReport.update({
        where: { id: report.id },
        data: {
          status: 'COMPLETED',
          completedAt: new Date(),
          findingsTotal: findings.length,
          bySeverity: counts as unknown as JsonIn,
          databasesCovered: snapshotCount,
        },
      });

      const summary =
        `Drift report ${report.id}: ${findings.length} finding(s). ` +
        `CRITICAL=${counts.CRITICAL} HIGH=${counts.HIGH} MEDIUM=${counts.MEDIUM} ` +
        `LOW=${counts.LOW} INFO=${counts.INFO}`;
      await scanLog.log('info', summary);
    },
    { connection, concurrency: 2 },
  );

  worker.on('failed', async (job, err) => {
    log.error({ err, jobId: job?.id }, 'Drift job failed');
    const reportId = job?.data?.reportId;
    if (!reportId) return;
    if (job && job.attemptsMade < (job.opts.attempts ?? 1)) return;
    await prisma.driftReport
      .update({
        where: { id: reportId },
        data: { status: 'FAILED', errorMessage: err.message, completedAt: new Date() },
      })
      .catch(() => undefined);
  });

  return worker;
}

async function loadParsedModels(prisma: PrismaClient, scanId: string): Promise<ParsedSequelizeModel[]> {
  const rows = await prisma.sequelizeModel.findMany({
    where: { service: { scanId } },
    include: { columns: true, indexes: true },
  });
  return rows.map((m) => ({
    modelName: m.modelName,
    tableName: m.tableName,
    filePath: m.filePath,
    definitionStyle: m.definitionStyle,
    timestamps: m.timestamps,
    paranoid: m.paranoid,
    underscored: m.underscored,
    freezeTableName: m.freezeTableName,
    schemaName: m.schemaName,
    // Prisma's JsonValue type is wider than ParserWarning[]; cast via unknown
    // so TS accepts the narrowing (we trust the writer side to put the right
    // shape in here).
    warnings: (m.warnings ?? []) as unknown as ParsedSequelizeModel['warnings'],
    columns: m.columns.map<ParsedColumn>((c) => ({
      fieldName: c.fieldName,
      columnName: c.columnName,
      rawType: c.rawType,
      type: c.normalizedType as unknown as NormalizedDataType,
      allowNull: c.allowNull,
      primaryKey: c.primaryKey,
      unique: c.unique as unknown as boolean | string,
      autoIncrement: c.autoIncrement,
      defaultValueRaw: c.defaultValueRaw,
      defaultValueKind: c.defaultValueKind as ParsedColumn['defaultValueKind'],
      comment: c.comment,
      references: (c.references ?? null) as ParsedColumn['references'],
      validations: (c.validations ?? []) as string[],
    })),
    indexes: m.indexes.map<ParsedIndex>((i) => ({
      name: i.name,
      fields: i.fields as unknown as string[],
      unique: i.unique,
      using: i.using,
      type: i.type,
    })),
  }));
}

/**
 * Builds a single merged InspectionResult from EVERY completed snapshot for a
 * scan — the union of all the environment's attached databases. Tables are
 * deduped by lowercased name (a table normally lives in exactly one DB; first
 * occurrence wins). This is what makes drift presence-based: detectDrift only
 * flags a model as MISSING_TABLE when its table is absent from the union.
 */
async function loadMergedInspectionResult(
  prisma: PrismaClient,
  scanId: string,
): Promise<{ snapshot: InspectionResult; snapshotCount: number }> {
  const snapshots = await prisma.dbSchemaSnapshot.findMany({
    where: { scanId, status: 'COMPLETED' },
    include: {
      targetDb: true,
      tables: { include: { columns: true, indexes: true } },
    },
    orderBy: { completedAt: 'desc' },
  });

  const seen = new Set<string>();
  const tables: InspectedTable[] = [];
  for (const snap of snapshots) {
    for (const t of snap.tables) {
      const key = t.tableName.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      tables.push({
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
      });
    }
  }

  const primary = snapshots[0] ?? null;
  return {
    snapshotCount: snapshots.length,
    snapshot: {
      databaseName: snapshots.map((s) => s.targetDb.databaseName).join(', ') || 'unknown',
      serverVersion: primary?.serverVersion ?? 'unknown',
      defaultCharset: primary?.defaultCharset ?? '',
      defaultCollation: primary?.defaultCollation ?? '',
      tables,
      startedAt: (primary?.startedAt?.toISOString() ??
        new Date().toISOString()) as InspectionResult['startedAt'],
      completedAt: (primary?.completedAt?.toISOString() ??
        new Date().toISOString()) as InspectionResult['completedAt'],
    },
  };
}

function countBySeverity(findings: Array<{ severity: DriftSeverity }>): DriftSeverityCount {
  const counts: DriftSeverityCount = { ...ZERO_COUNTS };
  for (const f of findings) counts[f.severity]++;
  return counts;
}

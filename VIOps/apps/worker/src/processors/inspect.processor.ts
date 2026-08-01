import { Queue, Worker, type ConnectionOptions } from 'bullmq';
import { decrypt, loadKeyFromBase64 } from '@scandrix/crypto';
import { loadConfig } from '@scandrix/config';
import type { Prisma, PrismaClient } from '@scandrix/db';
import type { Logger } from '@scandrix/logger';
import { inspectDatabase } from '@scandrix/mysql-inspector';
import {
  JOB_DEFAULTS,
  QUEUE_NAMES,
  type DriftJobPayload,
  type InspectJobPayload,
  type OptimizeJobPayload,
} from '@scandrix/shared-types';
import { makeScanLogger } from '../scan-log.js';

type JsonIn = Prisma.InputJsonValue;

export interface StartArgs {
  connection: ConnectionOptions;
  prisma: PrismaClient;
  log: Logger;
}

const encryptionKey = loadKeyFromBase64(loadConfig().CREDENTIAL_ENCRYPTION_KEY);

/**
 * Inspects the target DB by reading INFORMATION_SCHEMA, persists the snapshot
 * (tables, columns, indexes), then enqueues a drift detection job if a scan
 * is associated with the snapshot.
 */
export function startInspectWorker({ connection, prisma, log }: StartArgs): Worker<InspectJobPayload> {
  const driftQueue = new Queue<DriftJobPayload>(QUEUE_NAMES.DRIFT_DETECT, { connection });
  const optimizeQueue = new Queue<OptimizeJobPayload>(QUEUE_NAMES.OPTIMIZE, { connection });

  const worker = new Worker<InspectJobPayload>(
    QUEUE_NAMES.DB_INSPECT,
    async (job) => {
      const snapshot = await prisma.dbSchemaSnapshot.findUnique({
        where: { id: job.data.snapshotId },
        include: { targetDb: true },
      });
      if (!snapshot) throw new Error(`Snapshot ${job.data.snapshotId} not found.`);
      const td = snapshot.targetDb;

      const scanLog = job.data.scanId
        ? makeScanLogger({ prisma, scanId: job.data.scanId, base: log })
        : null;

      await prisma.dbSchemaSnapshot.update({
        where: { id: snapshot.id },
        data: { status: 'INSPECTING', startedAt: new Date() },
      });
      await scanLog?.log('info', `Inspecting target DB ${td.label} (${td.databaseName})`, {
        host: td.host,
      });

      // Decrypt the stored password just-in-time. Never logged.
      const credential = await prisma.encryptedCredential.findUnique({
        where: { label: td.passwordRef },
      });
      if (!credential) throw new Error(`Credential not found: ${td.passwordRef}`);
      const password = decrypt(
        {
          ciphertext: Buffer.from(credential.ciphertext),
          iv: Buffer.from(credential.iv),
          authTag: Buffer.from(credential.authTag),
        },
        encryptionKey,
      );

      const tableFilter = job.data.tableFilter;
      const result = await inspectDatabase({
        host: td.host,
        port: td.port,
        user: td.username,
        password,
        database: td.databaseName,
        tableFilter,
      });

      if (tableFilter && tableFilter.length > 0) {
        await scanLog?.log(
          'info',
          `Inspection scoped to ${tableFilter.length} code-referenced table(s).`,
          { tables: tableFilter.length },
        );
      }

      // Atomicity is enforced at the snapshot-status level, not via a single
      // interactive transaction — wrapping N table inserts inside one tx
      // blows Prisma's default 5s timeout on remote-DB metadata stores once
      // the inspected DB has more than a handful of tables.
      //
      // Idempotency: on a BullMQ retry the same snapshot row may already have
      // partial writes. Wipe them before re-inserting (cascade clears
      // columns + indexes).
      await prisma.dbTable.deleteMany({ where: { snapshotId: snapshot.id } });

      // Dedupe before insert. INFORMATION_SCHEMA *shouldn't* return duplicate
      // (schema, table) rows, but BullMQ stall-recovery can briefly run the
      // same job in parallel, and some MySQL setups return case-variant
      // duplicates. Either way, the (snapshot_id, schema, table) unique key
      // would explode. Keeping the first occurrence is correct because both
      // would have identical column/index data anyway.
      const seen = new Set<string>();
      const uniqueTables = result.tables.filter((t) => {
        const key = `${t.schemaName.toLowerCase()}::${t.tableName.toLowerCase()}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });

      let columnCount = 0;
      let createdTables = 0;
      for (const table of uniqueTables) {
        try {
          await prisma.dbTable.create({
            data: {
              snapshotId: snapshot.id,
              schemaName: table.schemaName,
              tableName: table.tableName,
              engine: table.engine,
              charset: table.charset,
              collation: table.collation,
              rowCount: table.rowCount !== null ? BigInt(table.rowCount) : null,
              dataSizeBytes: table.dataSizeBytes !== null ? BigInt(table.dataSizeBytes) : null,
              comment: table.comment,
              columns: {
                create: dedupeColumns(table.columns).map((c) => ({
                  columnName: c.columnName,
                  ordinalPosition: c.ordinalPosition,
                  dataType: c.dataType,
                  columnType: c.columnType,
                  normalizedType: c.normalizedType as unknown as JsonIn,
                  isNullable: c.isNullable,
                  columnDefault: c.columnDefault,
                  charset: c.charset,
                  collation: c.collation,
                  isPrimaryKey: c.isPrimaryKey,
                  isUnique: c.isUnique,
                  extra: c.extra,
                  comment: c.comment,
                })),
              },
              indexes: {
                create: dedupeIndexes(table.indexes).map((i) => ({
                  indexName: i.indexName,
                  isUnique: i.isUnique,
                  isPrimary: i.isPrimary,
                  indexType: i.indexType,
                  columns: i.columns as unknown as JsonIn,
                })),
              },
            },
          });
          columnCount += table.columns.length;
          createdTables++;
        } catch (err) {
          // Race-condition fallback: another concurrent attempt already wrote
          // this table for this snapshot. Skip it instead of aborting the run.
          if (err instanceof Error && /Unique constraint failed/i.test(err.message)) {
            await scanLog?.log('warn', `Skipped duplicate table ${table.tableName}`, {
              snapshotId: snapshot.id,
            });
            continue;
          }
          throw err;
        }
      }
      const totals = { tableCount: createdTables, columnCount };

      await prisma.dbSchemaSnapshot.update({
        where: { id: snapshot.id },
        data: {
          status: 'COMPLETED',
          completedAt: new Date(),
          serverVersion: result.serverVersion,
          defaultCharset: result.defaultCharset,
          defaultCollation: result.defaultCollation,
          tableCount: totals.tableCount,
          columnCount: totals.columnCount,
        },
      });
      await prisma.targetDatabase.update({
        where: { id: td.id },
        data: { lastInspectedAt: new Date() },
      });
      await scanLog?.log(
        'info',
        `Inspection complete: ${totals.tableCount} table(s), ${totals.columnCount} column(s).`,
      );

      // If this inspection was triggered by a scan, kick off downstream analysis.
      if (job.data.scanId) {
        const scanId = job.data.scanId;

        // Optimization is per-DB — one report per snapshot (index/schema advice
        // is specific to each database). Enqueue immediately on inspect.
        const optReport = await prisma.optimizationReport.upsert({
          where: { scanId_snapshotId: { scanId, snapshotId: snapshot.id } },
          create: { scanId, snapshotId: snapshot.id, status: 'QUEUED' },
          update: {
            status: 'QUEUED',
            errorMessage: null,
            findingsTotal: 0,
            healthScore: null,
            indexingScore: null,
            optimizationScore: null,
            bySeverity: null as unknown as JsonIn,
            byCategory: null as unknown as JsonIn,
            byArea: null as unknown as JsonIn,
          },
        });
        await optimizeQueue.add(
          'optimize',
          { reportId: optReport.id },
          { ...JOB_DEFAULTS, jobId: `optimize-${optReport.id}` },
        );
        await scanLog?.log('info', `Optimization enqueued (report ${optReport.id}).`);

        // Drift is per-SCAN and presence-based across ALL the environment's
        // databases: a model's table is only "missing" when absent from every
        // attached DB. So we enqueue drift exactly once — after the LAST
        // snapshot for this scan finishes inspecting (this snapshot is already
        // marked COMPLETED above, so it's excluded from the pending count).
        const pending = await prisma.dbSchemaSnapshot.count({
          where: { scanId, status: { in: ['QUEUED', 'INSPECTING'] } },
        });
        if (pending === 0) {
          const coveredCount = await prisma.dbSchemaSnapshot.count({
            where: { scanId, status: 'COMPLETED' },
          });
          const driftReport = await prisma.driftReport.upsert({
            where: { scanId },
            create: { scanId, snapshotId: snapshot.id, status: 'QUEUED', databasesCovered: coveredCount },
            update: {
              status: 'QUEUED',
              errorMessage: null,
              findingsTotal: 0,
              bySeverity: null as unknown as JsonIn,
              snapshotId: snapshot.id,
              databasesCovered: coveredCount,
            },
          });
          await driftQueue.add(
            'drift',
            { reportId: driftReport.id },
            { ...JOB_DEFAULTS, jobId: `drift-${driftReport.id}` },
          );
          await scanLog?.log(
            'info',
            `Drift detection enqueued (report ${driftReport.id}, across ${coveredCount} database(s)).`,
          );
        }
      }
    },
    {
      connection,
      concurrency: 2,
      // RDS round-trip latency × N table-creates can exceed BullMQ's default
      // 30s lock. When the lock expires, stall-recovery re-queues the job into
      // a second concurrent run — causing the (snapshot, schema, table) unique
      // conflict. 5 minutes is generous enough for ~500-table schemas.
      lockDuration: 5 * 60 * 1000,
      stalledInterval: 30 * 1000,
    },
  );

  worker.on('failed', async (job, err) => {
    log.error({ err, jobId: job?.id }, 'Inspect job failed');
    const snapshotId = job?.data?.snapshotId;
    if (!snapshotId) return;
    if (job && job.attemptsMade < (job.opts.attempts ?? 1)) return;
    await prisma.dbSchemaSnapshot
      .update({
        where: { id: snapshotId },
        data: { status: 'FAILED', errorMessage: err.message, completedAt: new Date() },
      })
      .catch(() => undefined);
  });

  return worker;
}

/** Inspector should not return duplicate column names per table, but defensive. */
function dedupeColumns<T extends { columnName: string }>(cols: T[]): T[] {
  const seen = new Set<string>();
  return cols.filter((c) => {
    const key = c.columnName.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Defensive dedup for indexes by (snapshot_id, index_name) constraint. */
function dedupeIndexes<T extends { indexName: string }>(idxs: T[]): T[] {
  const seen = new Set<string>();
  return idxs.filter((i) => {
    const key = i.indexName.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

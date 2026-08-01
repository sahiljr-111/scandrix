import { createHash } from 'node:crypto';
import mysql, { type Connection } from 'mysql2/promise';
import { Queue, Worker, type ConnectionOptions } from 'bullmq';
import { decrypt, loadKeyFromBase64 } from '@scandrix/crypto';
import { loadConfig } from '@scandrix/config';
import type { Prisma, PrismaClient } from '@scandrix/db';
import type { Logger } from '@scandrix/logger';
import { extractReferencedTables } from '@scandrix/query-validator';
import {
  QUEUE_NAMES,
  QUERY_SCHEDULER_POLICY,
  type QueryChunkCheckpoint,
  type QueryChunkPlan,
  type QueryExecutionPauseReason,
  type QueryExecuteJobPayload,
  type QueryRiskLevel,
  type RdsHealthSnapshot,
} from '@scandrix/shared-types';
import { refreshSnapshotForTables } from '../refresh-snapshot.js';
import {
  checkDirectMysqlHealth,
  mergeHealthSnapshots,
  type RdsHealthService,
  type RdsHealthThresholds,
} from '../rds-health.js';
import { bypassesProductionScheduler, shouldUseChunkedScheduler } from '../scheduler-bypass.js';
import {
  type MaintenanceWindowPolicy,
  nextMaintenanceWindowStart,
  retryCountAfterRescheduledClaim,
  retryCountForMaintenanceWindow,
} from '../maintenance-window.js';

type JsonIn = Prisma.InputJsonValue;
type WorkerHealthThresholds = RdsHealthThresholds & { lockWaitHighWatermarkMs: number };

const encryptionKey = loadKeyFromBase64(loadConfig().CREDENTIAL_ENCRYPTION_KEY);

/**
 * Risk levels that participate in the per-DB serialized execution queue.
 * SAFE/LOW execute freely; HIGH/MEDIUM/CRITICAL run one-at-a-time per DB
 * with a stabilization cooldown after each. Mirrors SERIALIZED_RISK_LEVELS
 * in apps/api/src/modules/query-analyzer/schedule-slot.service.ts.
 */
const SERIALIZED_RISK_LEVELS: QueryRiskLevel[] = QUERY_SCHEDULER_POLICY.serializedRiskLevels;
/** RDS stabilization window after a HIGH/MEDIUM/CRITICAL completion on a DB. */
const POST_COMPLETION_COOLDOWN_MS = QUERY_SCHEDULER_POLICY.postCompletionCooldownMs;
/** Re-check interval when another HIGH/MEDIUM/CRITICAL is still RUNNING on this DB. */
const SERIALIZATION_RECHECK_MS = QUERY_SCHEDULER_POLICY.schedulerTickMs;

interface BatchCheckpointPlan {
  kind: 'cursor-batch';
  selectSql: string;
  applySql: string;
  cursorColumn?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function escapeSqlValue(value: string | number | null): string {
  if (value === null) return 'NULL';
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  const text = String(value).replace(/\\/g, '\\\\').replace(/'/g, "''");
  return `'${text}'`;
}

function renderTemplate(template: string, replacements: Record<string, string>): string {
  return Object.entries(replacements).reduce(
    (rendered, [token, replacement]) => rendered.split(token).join(replacement),
    template,
  );
}

function parseBatchCheckpointPlan(checkpointData: unknown): BatchCheckpointPlan | null {
  if (!isRecord(checkpointData)) return null;
  const source = isRecord(checkpointData.meta) ? checkpointData.meta : checkpointData;
  if (
    source.kind !== 'cursor-batch' ||
    typeof source.selectSql !== 'string' ||
    typeof source.applySql !== 'string'
  ) {
    return null;
  }

  return {
    kind: 'cursor-batch',
    selectSql: source.selectSql,
    applySql: source.applySql,
    cursorColumn: typeof source.cursorColumn === 'string' ? source.cursorColumn : undefined,
  };
}

function parseCheckpointState(checkpointData: unknown): {
  cursor: string | number | null;
  processedCount: number;
  batchSize: number | null;
} {
  if (!isRecord(checkpointData)) {
    return { cursor: null, processedCount: 0, batchSize: null };
  }

  return {
    cursor:
      typeof checkpointData.cursor === 'string' || typeof checkpointData.cursor === 'number'
        ? checkpointData.cursor
        : null,
    processedCount:
      typeof checkpointData.processedCount === 'number' && Number.isFinite(checkpointData.processedCount)
        ? checkpointData.processedCount
        : 0,
    batchSize:
      typeof checkpointData.batchSize === 'number' && Number.isFinite(checkpointData.batchSize)
        ? checkpointData.batchSize
        : null,
  };
}

function buildCheckpointData(params: {
  checkpointData: unknown;
  cursor: string | number | null;
  processedCount: number;
  batchSize: number | null;
}): JsonIn {
  const base = isRecord(params.checkpointData) ? params.checkpointData : {};
  return {
    ...base,
    cursor: params.cursor,
    processedCount: params.processedCount,
    batchSize: params.batchSize,
  } as unknown as JsonIn;
}

export interface StartArgs {
  connection: ConnectionOptions;
  prisma: PrismaClient;
  log: Logger;
  healthService: RdsHealthService;
  healthThresholds: WorkerHealthThresholds;
  maintenanceWindow: MaintenanceWindowPolicy;
}

/**
 * Connects to the target DB and runs ONE statement on behalf of an
 * approved execution row. Captures duration, affected rows, and EXPLAIN
 * for the executed query.
 *
 * Safety rules baked in:
 *   - We never re-validate or transform the SQL here. The validator decided
 *     at analyze-time that this query is approved. This worker only executes.
 *   - The rollback SQL stored on the assessment is NEVER auto-executed.
 *   - Execution is non-multi-statement (mysql2's default) so even if the
 *     user squeezed two statements in, only the first runs.
 *   - A wall-clock timeout terminates the connection if the statement
 *     exceeds it — defense against runaway operations.
 */
export function startExecuteWorker({
  connection,
  prisma,
  log,
  healthService,
  healthThresholds,
  maintenanceWindow,
}: StartArgs): Worker<QueryExecuteJobPayload> {
  // Re-enqueue handle for the serialization defer path. We can't throw from
  // the processor (BullMQ would mark the job failed and the on('failed')
  // hook would flip the execution row to FAILED) — so when an earlier query
  // on the same DB is still RUNNING or the cooldown is in effect, we put a
  // fresh delayed job on the same queue and return cleanly.
  const queue = new Queue<QueryExecuteJobPayload>(QUEUE_NAMES.QUERY_EXECUTE, { connection });

  const worker = new Worker<QueryExecuteJobPayload>(
    QUEUE_NAMES.QUERY_EXECUTE,
    async (job) => {
      const execution = await prisma.queryExecution.findUnique({
        where: { id: job.data.executionId },
        include: {
          assessment: { include: { targetDb: true } },
        },
      });
      if (!execution) throw new Error(`Execution ${job.data.executionId} not found.`);
      if (execution.status === 'CANCELLED') {
        log.info({ executionId: execution.id }, 'Execution cancelled before run; skipping.');
        return;
      }

      // Phase 2 defense in depth: even though the API layer is supposed to
      // enqueue only APPROVED+QUEUED executions, the worker re-verifies
      // before opening a DB connection. Anything that's not QUEUED here is
      // either a stale tampered row, a re-enqueue bug, or a CANCEL that
      // raced — refuse to run it.
      if (execution.status !== 'QUEUED' && execution.status !== 'RESCHEDULED') {
        log.warn(
          { executionId: execution.id, status: execution.status },
          'Refusing to run execution: status is not runnable.',
        );
        await prisma.queryExecution.update({
          where: { id: execution.id },
          data: {
            status: 'FAILED',
            errorMessage: `Worker refused execution in status ${execution.status}.`,
            completedAt: new Date(),
          },
        });
        return;
      }
      const td = execution.assessment.targetDb;
      const stagingBypass = bypassesProductionScheduler(td);
      const now = new Date();
      const retryCountInMaintenanceWindow = retryCountForMaintenanceWindow({
        retryCount: execution.retryCount,
        rescheduledAt: execution.rescheduledAt,
        now,
        policy: maintenanceWindow,
      });
      if (
        !stagingBypass &&
        execution.status === 'RESCHEDULED' &&
        retryCountInMaintenanceWindow >= QUERY_SCHEDULER_POLICY.maxRetriesPerMaintenanceWindow
      ) {
        const message =
          'Auto-retry cap reached for this rescheduled execution. Escalate to on-call before retrying manually.';
        await prisma.queryExecution.update({
          where: { id: execution.id },
          data: {
            status: 'FAILED',
            errorMessage: message,
            completedAt: new Date(),
            lastPauseReason: 'HIGH_LOAD_TIMEOUT',
          },
        });
        await prisma.auditLogEntry
          .create({
            data: {
              action: 'EXECUTION_RAN',
              actorId: execution.approvedById ?? execution.submittedById ?? null,
              subjectType: 'EXECUTION',
              subjectId: execution.id,
              payload: {
                status: 'FAILED',
                reason: 'RETRY_CAP_REACHED',
                retryCount: retryCountInMaintenanceWindow,
                rawRetryCount: execution.retryCount,
                rescheduledAt: execution.rescheduledAt?.toISOString() ?? null,
              },
            },
          })
          .catch((auditErr) =>
            log.warn({ err: auditErr }, 'Audit write failed (retry cap).'),
          );
        log.warn({ executionId: execution.id }, message);
        return;
      }

      // Per-DB serialization gate. For HIGH/MEDIUM/CRITICAL queries we never
      // run two on the same DB concurrently, FIFO by scheduledAt, with a 60s
      // RDS-stabilization cooldown between runs. Cheaper queries (SAFE/LOW)
      // are not affected.
      //
      // On defer: we re-enqueue a delayed job for the same executionId and
      // return without claiming. The row stays QUEUED, the stalled-execution
      // reaper still applies if the queue gets stuck for >1h past scheduledAt.
      if (
        !stagingBypass &&
        execution.frozenTargetDbId &&
        SERIALIZED_RISK_LEVELS.includes(execution.assessment.riskLevel)
      ) {
        const gate = await checkSerializationGate(prisma, {
          executionId: execution.id,
          targetDbId: execution.frozenTargetDbId,
          scheduledAt: execution.scheduledAt,
          isRescheduled: execution.status === 'RESCHEDULED',
        });
        if (!gate.canStart) {
          log.info(
            {
              executionId: execution.id,
              reason: gate.reason,
              deferMs: gate.deferMs,
            },
            'Per-DB serialization: deferring execution.',
          );
          await queue.add('execute', { executionId: execution.id }, { delay: gate.deferMs });
          return;
        }
      }

      // BLOCKER fix: atomic QUEUED → RUNNING claim. If BullMQ's stall
      // recovery delivers this job to a second worker while the first is
      // still running (or if a manual re-enqueue happens), only ONE worker
      // can claim the row. The updateMany with a status precondition
      // succeeds for the first claimer (count=1) and is a no-op for the
      // loser (count=0), which then bails without ever touching the DB
      // connection. Combined with the SQL-hash freeze, this prevents
      // double-execution of DDL/DML.
      const wasRescheduled = execution.status === 'RESCHEDULED';
      const retryCountAfterClaim = wasRescheduled
        ? retryCountAfterRescheduledClaim({
            retryCount: execution.retryCount,
            rescheduledAt: execution.rescheduledAt,
            now,
            policy: maintenanceWindow,
          })
        : execution.retryCount;
      const claim = await prisma.queryExecution.updateMany({
        where: { id: execution.id, status: { in: ['QUEUED', 'RESCHEDULED'] } },
        data: {
          status: 'RUNNING',
          startedAt: now,
          pausedAt: null,
          pausedReason: null,
          ...(wasRescheduled ? { retryCount: retryCountAfterClaim } : {}),
        },
      });
      if (claim.count === 0) {
        log.warn(
          { executionId: execution.id },
          'Lost race to claim QUEUED execution — another worker beat us. Skipping.',
        );
        return;
      }

      // SQL-tamper re-check: hash the SQL we're about to run and compare to
      // the snapshot stored at submit/approve time. If they diverge, abort.
      // (Pre-Phase-2 rows have a null `frozenSqlHash`; we don't enforce on
      // those so the demo history keeps replaying cleanly.)
      if (execution.frozenSqlHash) {
        const computed = createHash('sha256').update(execution.sqlExecuted).digest('hex');
        if (computed !== execution.frozenSqlHash) {
          log.error(
            { executionId: execution.id },
            'SQL hash mismatch — refusing to run (row was tampered with between approval and execution).',
          );
          await prisma.queryExecution.update({
            where: { id: execution.id },
            data: {
              status: 'FAILED',
              errorMessage:
                'SQL hash mismatch — execution refused. The query was modified after approval.',
              completedAt: new Date(),
            },
          });
          return;
        }
      }

      // Target DB tamper check: same idea for the targetDbId. If the API was
      // tricked into pointing this execution at a different DB after the
      // approval moment, the worker catches it here.
      if (
        execution.frozenTargetDbId &&
        execution.frozenTargetDbId !== execution.assessment.targetDbId
      ) {
        log.error(
          { executionId: execution.id },
          'Target DB mismatch — refusing to run (assessment targetDb changed after approval).',
        );
        await prisma.queryExecution.update({
          where: { id: execution.id },
          data: {
            status: 'FAILED',
            errorMessage:
              'Target DB mismatch — execution refused. The assessment was repointed after approval.',
            completedAt: new Date(),
          },
        });
        return;
      }

      const useSsl = /\.(rds\.amazonaws\.com|amazonaws\.com)$/i.test(td.host);
      let client: Connection | null = null;
      const startedAtNs = process.hrtime.bigint();

      try {
        // Credential lookup + decrypt inside the try block. The audit caught
        // that decrypt() can throw (auth-tag mismatch on a tampered or
        // rotated credential), and if it threw outside try the catch below
        // wouldn't mark the execution FAILED — the row would sit in RUNNING
        // forever until the stalled-execution reaper picked it up.
        const credential = await prisma.encryptedCredential.findUnique({
          where: { label: td.passwordRef },
        });
        if (!credential) {
          throw new Error(`Credential not found: ${td.passwordRef}`);
        }
        const password = decrypt(
          {
            ciphertext: Buffer.from(credential.ciphertext),
            iv: Buffer.from(credential.iv),
            authTag: Buffer.from(credential.authTag),
          },
          encryptionKey,
        );

        client = await mysql.createConnection({
          host: td.host,
          port: td.port,
          user: td.username,
          password,
          database: td.databaseName,
          connectTimeout: 15_000,
          // Hard refuse multi-statement input — even if user crafted it.
          multipleStatements: false,
          ...(useSsl ? { ssl: { rejectUnauthorized: false } } : {}),
        });

        // Server-side statement timeout: caps any single SQL at ~8 minutes
        // (under the BullMQ lockDuration of 10min). Without this, a runaway
        // query holds the worker + DB connection indefinitely, starving the
        // pool and preventing the stalled-execution reaper from claiming it.
        // For MySQL 5.7+ the variable is max_execution_time (milliseconds,
        // SELECT only); 8.0+ supports it on all DML. We try-catch the SET
        // so older MySQL versions don't abort the run.
        await client
          .query('SET SESSION max_execution_time = 480000')
          .catch((err) =>
            log.debug(
              { err, executionId: execution.id },
              'max_execution_time not supported on this MySQL version; continuing.',
            ),
          );

        const chunkPlan = parseChunkPlan(execution.chunkPlan);
        if (chunkPlan && shouldUseChunkedScheduler(chunkPlan, td)) {
          await runChunkedExecution({
            prisma,
            queue,
            log,
            client,
            execution: {
              id: execution.id,
              scheduledAt: execution.scheduledAt,
              windowEndsAt: execution.windowEndsAt,
              maxExecutionDurationMs: execution.maxExecutionDurationMs,
              lastCompletedCursor: execution.lastCompletedCursor,
              chunksCompleted: execution.chunksCompleted,
              totalExecutionSeconds: execution.totalExecutionSeconds,
              durationMs: execution.durationMs,
              affectedRows: execution.affectedRows,
              frozenTargetDbId: execution.frozenTargetDbId,
              approvedById: execution.approvedById,
              submittedById: execution.submittedById,
              retryCount: retryCountAfterClaim,
            },
            plan: chunkPlan,
            healthService,
            healthThresholds,
            maintenanceWindow,
            targetDb: {
              id: td.id,
              label: td.label,
              awsRegion: td.awsRegion,
              rdsResourceType: td.rdsResourceType,
              rdsDbInstanceIdentifier: td.rdsDbInstanceIdentifier,
              rdsDbClusterIdentifier: td.rdsDbClusterIdentifier,
              rdsInstanceIdentifierForHealth: td.rdsInstanceIdentifierForHealth,
            },
          });
          return;
        }

        // EXPLAIN first for SELECT/UPDATE/DELETE — non-destructive, gives us a
        // plan to log. Skip for DDL (EXPLAIN doesn't apply uniformly).
        const sqlTrimmed = execution.sqlExecuted.trim();
        const isExplainable = /^(select|update|delete|insert)\b/i.test(sqlTrimmed);
        let explainPlan: unknown = null;
        if (isExplainable) {
          try {
            const [rows] = await client.query(`EXPLAIN ${sqlTrimmed}`);
            explainPlan = rows;
          } catch (err) {
            // EXPLAIN can fail on some statements (e.g., INSERT...SELECT shapes).
            // Don't abort the run on EXPLAIN failure.
            log.debug({ err, executionId: execution.id }, 'EXPLAIN failed; continuing.');
          }
        }

        // The real run.
        const [result] = await client.query(sqlTrimmed);
        const durationMs = Number((process.hrtime.bigint() - startedAtNs) / 1_000_000n);

        // mysql2 returns OkPacket for DML/DDL with `affectedRows`. Selects
        // return RowDataPacket[] — we record the row count instead.
        let affectedRows: number | null = null;
        if (Array.isArray(result)) {
          affectedRows = result.length;
        } else if (result && typeof result === 'object' && 'affectedRows' in result) {
          affectedRows = (result as { affectedRows: number }).affectedRows;
        }

        await prisma.queryExecution.update({
          where: { id: execution.id },
          data: {
            status: 'COMPLETED',
            completedAt: new Date(),
            durationMs,
            affectedRows,
            executionLog: {
              explainPlan,
              result: Array.isArray(result) ? { rowCount: result.length } : result,
            } as unknown as JsonIn,
          },
        });

        // Audit the final outcome. Fire-and-forget — never block completion.
        await prisma.auditLogEntry
          .create({
            data: {
              action: 'EXECUTION_RAN',
              actorId: execution.approvedById ?? execution.submittedById ?? null,
              subjectType: 'EXECUTION',
              subjectId: execution.id,
              payload: {
                status: 'COMPLETED',
                durationMs,
                affectedRows,
                targetEnvironment: td.environment,
                stagingSchedulerBypass: stagingBypass,
                schedulerBypassReason: stagingBypass ? 'TARGET_DB_STAGING' : null,
              },
            },
          })
          .catch((auditErr) =>
            log.warn({ err: auditErr }, 'Audit write failed (EXECUTION_RAN/COMPLETED).'),
          );

        log.info(
          { executionId: execution.id, durationMs, affectedRows },
          'Execution completed.',
        );

        // If the executed SQL was DDL, refresh the affected tables in the
        // latest snapshot so the UI's table/column counts and the NL→SQL
        // translation context don't drift from reality. Live validation
        // doesn't depend on this — it's a UX consistency safeguard.
        if (isDdl(sqlTrimmed)) {
          const affectedTables = extractReferencedTables(sqlTrimmed);
          if (affectedTables.length > 0) {
            await refreshSnapshotForTables({
              prisma,
              log,
              targetDbId: td.id,
              tableNames: affectedTables,
            });
          }
        }
      } catch (err) {
        const durationMs = Number((process.hrtime.bigint() - startedAtNs) / 1_000_000n);
        const message = err instanceof Error ? err.message : 'Execution failed.';
        await prisma.queryExecution.update({
          where: { id: execution.id },
          data: {
            status: 'FAILED',
            completedAt: new Date(),
            durationMs,
            errorMessage: message,
          },
        });
        await prisma.auditLogEntry
          .create({
            data: {
              action: 'EXECUTION_RAN',
              actorId: execution.approvedById ?? execution.submittedById ?? null,
              subjectType: 'EXECUTION',
              subjectId: execution.id,
              payload: {
                status: 'FAILED',
                durationMs,
                error: message,
                targetEnvironment: td.environment,
                stagingSchedulerBypass: stagingBypass,
                schedulerBypassReason: stagingBypass ? 'TARGET_DB_STAGING' : null,
              },
            },
          })
          .catch((auditErr) =>
            log.warn({ err: auditErr }, 'Audit write failed (EXECUTION_RAN/FAILED).'),
          );
        log.error({ err, executionId: execution.id, durationMs }, 'Execution failed.');
        // Rethrow so BullMQ records the failure too — but no retry. Execution
        // jobs are user-approved one-shots; retrying could double-apply work.
        throw err;
      } finally {
        if (client) {
          await client.end().catch(() => undefined);
        }
      }
    },
    {
      connection,
      // Concurrency 1 per worker: do NOT run two executions in parallel against
      // the same DB by accident. Scale horizontally by running multiple workers.
      concurrency: 1,
      lockDuration: 10 * 60 * 1000,
      stalledInterval: 30 * 1000,
      // Cap how many times BullMQ may flag a single job as stalled before
      // moving it to the failed set. Default is 1; we set 2 to tolerate a
      // single transient lock-extension hiccup, but no further — without this
      // a poison-pill job could cycle through stalled-then-retried forever,
      // burning Redis memory and worker CPU.
      maxStalledCount: 2,
    },
  );

  worker.on('failed', async (job, err) => {
    log.error({ err, jobId: job?.id }, 'Execute job failed at the queue level.');
    const executionId = job?.data?.executionId;
    if (!executionId) return;
    // We already wrote FAILED inside the processor; this is a backstop for
    // jobs that didn't even reach the processor body (e.g., dropped before run).
    await prisma.queryExecution
      .updateMany({
        where: { id: executionId, status: 'QUEUED' },
        data: { status: 'FAILED', errorMessage: err.message, completedAt: new Date() },
      })
      .catch(() => undefined);
  });

  return worker;
}

/**
 * Returns true when the statement is schema-changing — used to decide whether
 * to refresh the snapshot afterwards. Conservative: anything that could mutate
 * a table's column or index set counts as DDL.
 */
function isDdl(sql: string): boolean {
  return /^\s*(ALTER|CREATE|DROP|RENAME|TRUNCATE)\b/i.test(sql);
}

function parseChunkPlan(value: unknown): QueryChunkPlan | null {
  if (!isRecord(value)) return null;
  if (
    value.kind !== 'primary-key-cursor' ||
    typeof value.operation !== 'string' ||
    typeof value.tableName !== 'string' ||
    typeof value.primaryKeyColumn !== 'string' ||
    typeof value.chunkSize !== 'number' ||
    typeof value.selectIdsSql !== 'string' ||
    typeof value.pkListToken !== 'string'
  ) {
    return null;
  }
  return {
    kind: 'primary-key-cursor',
    operation: value.operation as QueryChunkPlan['operation'],
    tableName: value.tableName,
    tableAlias: typeof value.tableAlias === 'string' ? value.tableAlias : null,
    primaryKeyColumn: value.primaryKeyColumn,
    chunkSize: value.chunkSize,
    estimatedTotalRows:
      typeof value.estimatedTotalRows === 'number' ? value.estimatedTotalRows : null,
    selectIdsSql: value.selectIdsSql,
    selectRowsSql: typeof value.selectRowsSql === 'string' ? value.selectRowsSql : null,
    applySqlTemplate:
      typeof value.applySqlTemplate === 'string' ? value.applySqlTemplate : null,
    pkListToken: value.pkListToken,
  };
}

async function collectRdsHealthSnapshot(params: {
  healthService: RdsHealthService;
  client: Connection;
  healthThresholds: WorkerHealthThresholds;
  targetDb: {
    id: string;
    label: string;
    awsRegion: string | null;
    rdsResourceType: 'DB_INSTANCE' | 'AURORA_CLUSTER' | null;
    rdsDbInstanceIdentifier: string | null;
    rdsDbClusterIdentifier: string | null;
    rdsInstanceIdentifierForHealth: string | null;
  };
}): Promise<RdsHealthSnapshot> {
  const providerSnapshot = await params.healthService
    .checkBeforeStart({
      targetDb: params.targetDb,
    })
    .catch((err) =>
      warningHealthSnapshot(
        'rds-health-provider',
        `RDS health provider failed: ${err instanceof Error ? err.message : err}`,
      ),
    );

  const directSnapshot = await checkDirectMysqlHealth(params.client, params.healthThresholds).catch(
    (err) =>
      warningHealthSnapshot(
        'mysql-direct',
        `Direct MySQL health check failed: ${err instanceof Error ? err.message : err}`,
      ),
  );

  return mergeHealthSnapshots([providerSnapshot, directSnapshot]);
}

function warningHealthSnapshot(provider: string, note: string): RdsHealthSnapshot {
  return {
    status: 'WARNING',
    provider,
    checkedAt: new Date().toISOString(),
    cpuUtilizationPct: null,
    freeableMemoryBytes: null,
    readIops: null,
    writeIops: null,
    diskQueueDepth: null,
    region: null,
    resourceType: null,
    dbInstanceIdentifier: null,
    dbClusterIdentifier: null,
    instanceIdentifierForHealth: null,
    databaseConnections: null,
    dbLoadAvg: null,
    lockWaits: null,
    replicaLagSeconds: null,
    notes: [note],
  };
}

export async function runChunkedExecution(params: {
  prisma: PrismaClient;
  queue: Queue<QueryExecuteJobPayload>;
  log: Logger;
  client: Connection;
  execution: {
    id: string;
    scheduledAt: Date | null;
    windowEndsAt: Date | null;
    maxExecutionDurationMs: number | null;
    lastCompletedCursor: string | null;
    chunksCompleted: number;
    totalExecutionSeconds: number;
    durationMs: number | null;
    affectedRows: number | null;
    frozenTargetDbId: string | null;
    approvedById: string | null;
    submittedById: string | null;
    retryCount: number;
  };
  plan: QueryChunkPlan;
  healthService: RdsHealthService;
  healthThresholds: WorkerHealthThresholds;
  maintenanceWindow?: MaintenanceWindowPolicy;
  targetDb: {
    id: string;
    label: string;
    awsRegion: string | null;
    rdsResourceType: 'DB_INSTANCE' | 'AURORA_CLUSTER' | null;
    rdsDbInstanceIdentifier: string | null;
    rdsDbClusterIdentifier: string | null;
    rdsInstanceIdentifierForHealth: string | null;
  };
}): Promise<void> {
  const preflight = await collectRdsHealthSnapshot(params);
  if (preflight.status === 'CRITICAL') {
    await pauseChunkedExecution({
      ...params,
      reason: 'HIGH_LOAD_TIMEOUT',
      pausedReason: 'RDS health check is CRITICAL before starting/resuming.',
      nextEligibleAt: new Date(Date.now() + QUERY_SCHEDULER_POLICY.schedulerTickMs),
      healthSnapshot: preflight,
      runtimeMs: params.execution.durationMs ?? 0,
    });
    return;
  }

  let cursor: string | number | null = params.execution.lastCompletedCursor;
  let chunksCompleted = params.execution.chunksCompleted;
  let totalExecutionSeconds = params.execution.totalExecutionSeconds;
  let durationMs = params.execution.durationMs ?? 0;
  let rowsProcessed = params.execution.affectedRows ?? 0;
  let lastHealthSnapshot: RdsHealthSnapshot | null = preflight;

  for (;;) {
    const chunk = await executeChunk(params.client, params.plan, cursor);
    if (chunk.rowCount === 0) {
      await completeChunkedExecution({
        prisma: params.prisma,
        log: params.log,
        execution: params.execution,
        durationMs,
        rowsProcessed,
        healthSnapshot: lastHealthSnapshot,
      });
      return;
    }

    cursor = chunk.cursorEnd;
    chunksCompleted += 1;
    rowsProcessed += chunk.rowCount;
    durationMs += chunk.durationMs;
    totalExecutionSeconds += Math.max(1, Math.ceil(chunk.durationMs / 1000));

    const checkpoint: QueryChunkCheckpoint = {
      kind: 'primary-key-cursor',
      tableName: params.plan.tableName,
      primaryKeyColumn: params.plan.primaryKeyColumn,
      lastCompletedCursor: cursor,
      chunkSize: params.plan.chunkSize,
      chunksCompleted,
      totalRowsProcessed: rowsProcessed,
      totalExecutionSeconds,
    };

    await params.prisma.queryExecution.update({
      where: { id: params.execution.id },
      data: {
        checkpointData: checkpoint as unknown as JsonIn,
        lastCompletedCursor: cursor === null ? null : String(cursor),
        chunksCompleted,
        totalExecutionSeconds,
        durationMs,
        affectedRows: rowsProcessed,
        executionLog: {
          lastChunk: {
            chunkNumber: chunksCompleted,
            cursorStart: chunk.cursorStart,
            cursorEnd: chunk.cursorEnd,
            rowCount: chunk.rowCount,
            durationMs: chunk.durationMs,
          },
        } as unknown as JsonIn,
      },
    });

    lastHealthSnapshot = await collectRdsHealthSnapshot(params);
    await params.prisma.queryExecution.update({
      where: { id: params.execution.id },
      data: { lastMetricsSnapshot: lastHealthSnapshot as unknown as JsonIn },
    });

    await params.prisma.queryExecutionChunkLog
      .create({
        data: {
          executionId: params.execution.id,
          chunkNumber: chunksCompleted,
          cursorStart: chunk.cursorStart === null ? null : String(chunk.cursorStart),
          cursorEnd: chunk.cursorEnd === null ? null : String(chunk.cursorEnd),
          rowCount: chunk.rowCount,
          durationMs: chunk.durationMs,
          healthSnapshot: lastHealthSnapshot as unknown as JsonIn,
        },
      })
      .catch((err) =>
        params.log.warn(
          { err, executionId: params.execution.id, chunkNumber: chunksCompleted },
          'Chunk log write failed.',
        ),
      );

    params.log.info(
      {
        executionId: params.execution.id,
        chunkNumber: chunksCompleted,
        cursorStart: chunk.cursorStart,
        cursorEnd: chunk.cursorEnd,
        rowCount: chunk.rowCount,
        durationMs: chunk.durationMs,
        health: lastHealthSnapshot?.status ?? 'UNKNOWN',
      },
      'Chunk completed and checkpoint saved.',
    );

    const pause = await chooseChunkBoundaryPause({
      prisma: params.prisma,
      executionId: params.execution.id,
      targetDbId: params.execution.frozenTargetDbId,
      totalExecutionSeconds,
      maxExecutionDurationMs: params.execution.maxExecutionDurationMs,
      windowEndsAt: params.execution.windowEndsAt,
      healthSnapshot: lastHealthSnapshot,
      maintenanceWindow: params.maintenanceWindow,
    });
    if (pause) {
      await pauseChunkedExecution({
        ...params,
        reason: pause.reason,
        pausedReason: pause.message,
        nextEligibleAt: pause.nextEligibleAt,
        healthSnapshot: lastHealthSnapshot,
        runtimeMs: durationMs,
      });
      return;
    }
  }
}

async function executeChunk(
  client: Connection,
  plan: QueryChunkPlan,
  cursor: string | number | null,
): Promise<{
  rowCount: number;
  cursorStart: string | number | null;
  cursorEnd: string | number | null;
  durationMs: number;
}> {
  const startedAtNs = process.hrtime.bigint();

  if (plan.operation === 'SELECT') {
    if (!plan.selectRowsSql) throw new Error('SELECT chunk plan is missing selectRowsSql.');
    const [rows] = await client.query(plan.selectRowsSql, [cursor, cursor, plan.chunkSize]);
    const rowArray = Array.isArray(rows) ? rows : [];
    const ids = readPrimaryKeyValues(rowArray, plan.primaryKeyColumn);
    return {
      rowCount: rowArray.length,
      cursorStart: cursor,
      cursorEnd: ids[ids.length - 1] ?? cursor,
      durationMs: Number((process.hrtime.bigint() - startedAtNs) / 1_000_000n),
    };
  }

  if (!plan.applySqlTemplate) {
    throw new Error(`${plan.operation} chunk plan is missing applySqlTemplate.`);
  }

  await client.beginTransaction();
  try {
    const [idRows] = await client.query(plan.selectIdsSql, [cursor, cursor, plan.chunkSize]);
    const ids = readPrimaryKeyValues(Array.isArray(idRows) ? idRows : [], '__scandrix_pk');
    if (ids.length === 0) {
      await client.commit();
      return {
        rowCount: 0,
        cursorStart: cursor,
        cursorEnd: cursor,
        durationMs: Number((process.hrtime.bigint() - startedAtNs) / 1_000_000n),
      };
    }

    const placeholders = ids.map(() => '?').join(', ');
    const applySql = plan.applySqlTemplate.split(plan.pkListToken).join(placeholders);
    await client.query(applySql, ids);
    await client.commit();
    return {
      rowCount: ids.length,
      cursorStart: cursor,
      cursorEnd: ids[ids.length - 1] ?? cursor,
      durationMs: Number((process.hrtime.bigint() - startedAtNs) / 1_000_000n),
    };
  } catch (err) {
    await client.rollback().catch(() => undefined);
    throw err;
  }
}

async function completeChunkedExecution(params: {
  prisma: PrismaClient;
  log: Logger;
  execution: {
    id: string;
    approvedById: string | null;
    submittedById: string | null;
  };
  durationMs: number;
  rowsProcessed: number;
  healthSnapshot: RdsHealthSnapshot | null;
}): Promise<void> {
  await params.prisma.queryExecution.update({
    where: { id: params.execution.id },
    data: {
      status: 'COMPLETED',
      completedAt: new Date(),
      durationMs: params.durationMs,
      affectedRows: params.rowsProcessed,
      pausedAt: null,
      pausedReason: null,
      lastPauseReason: null,
      lastMetricsSnapshot: params.healthSnapshot as unknown as JsonIn,
    },
  });
  await params.prisma.auditLogEntry
    .create({
      data: {
        action: 'EXECUTION_RAN',
        actorId: params.execution.approvedById ?? params.execution.submittedById ?? null,
        subjectType: 'EXECUTION',
        subjectId: params.execution.id,
        payload: {
          status: 'COMPLETED',
          durationMs: params.durationMs,
          affectedRows: params.rowsProcessed,
          mode: 'chunked',
        },
      },
    })
    .catch((auditErr) =>
      params.log.warn({ err: auditErr }, 'Audit write failed (chunked completion).'),
    );
  params.log.info(
    { executionId: params.execution.id, durationMs: params.durationMs },
    'Chunked execution completed.',
  );
}

async function pauseChunkedExecution(params: {
  prisma: PrismaClient;
  queue: Queue<QueryExecuteJobPayload>;
  log: Logger;
  execution: {
    id: string;
    scheduledAt: Date | null;
    totalExecutionSeconds: number;
    durationMs: number | null;
    retryCount: number;
    approvedById: string | null;
    submittedById: string | null;
  };
  reason: QueryExecutionPauseReason;
  pausedReason: string;
  nextEligibleAt: Date;
  healthSnapshot: RdsHealthSnapshot | null;
  runtimeMs?: number;
}): Promise<void> {
  const runtimeMs =
    params.runtimeMs ??
    params.execution.durationMs ??
    Math.max(0, params.execution.totalExecutionSeconds) * 1000;

  await params.prisma.queryExecution.update({
    where: { id: params.execution.id },
    data: {
      status: 'RESCHEDULED',
      pausedAt: new Date(),
      pausedReason: params.pausedReason,
      rescheduledAt: new Date(),
      nextEligibleAt: params.nextEligibleAt,
      lastPauseReason: params.reason,
      lastMetricsSnapshot: params.healthSnapshot as unknown as JsonIn,
    },
  });
  await params.prisma.auditLogEntry
    .create({
      data: {
        action: 'EXECUTION_RESCHEDULED',
        actorId: params.execution.approvedById ?? params.execution.submittedById ?? null,
        subjectType: 'EXECUTION',
        subjectId: params.execution.id,
        payload: {
          queryId: params.execution.id,
          originalScheduleTime: params.execution.scheduledAt?.toISOString() ?? null,
          retryCount: params.execution.retryCount,
          runtimeMs,
          pauseReason: params.reason,
          reason: params.reason,
          pausedReason: params.pausedReason,
          nextEligibleAt: params.nextEligibleAt.toISOString(),
          healthMetricsSnapshot: params.healthSnapshot as unknown as JsonIn,
          healthSnapshot: params.healthSnapshot as unknown as JsonIn,
        } as unknown as JsonIn,
      },
    })
    .catch((auditErr) =>
      params.log.warn({ err: auditErr }, 'Audit write failed (execution rescheduled).'),
    );
  const delay = Math.max(
    QUERY_SCHEDULER_POLICY.schedulerTickMs,
    params.nextEligibleAt.getTime() - Date.now(),
  );
  await params.queue.add('execute', { executionId: params.execution.id }, { delay });
  params.log.info(
    {
      executionId: params.execution.id,
      reason: params.reason,
      delay,
    },
    'Chunked execution paused at checkpoint and re-enqueued.',
  );
}

async function chooseChunkBoundaryPause(params: {
  prisma: PrismaClient;
  executionId: string;
  targetDbId: string | null;
  totalExecutionSeconds: number;
  maxExecutionDurationMs: number | null;
  windowEndsAt: Date | null;
  healthSnapshot: RdsHealthSnapshot | null;
  maintenanceWindow?: MaintenanceWindowPolicy;
}): Promise<{
  reason: QueryExecutionPauseReason;
  message: string;
  nextEligibleAt: Date;
} | null> {
  const now = new Date();
  if (
    params.maxExecutionDurationMs &&
    params.totalExecutionSeconds * 1000 >= params.maxExecutionDurationMs
  ) {
    return {
      reason: 'MAX_DURATION_REACHED',
      message: 'Maximum accumulated execution duration reached at a chunk boundary.',
      nextEligibleAt: nextMaintenanceWindowStart(now, params.maintenanceWindow),
    };
  }
  if (params.windowEndsAt && now.getTime() >= params.windowEndsAt.getTime()) {
    return {
      reason: 'MAINTENANCE_WINDOW_END',
      message: 'Maintenance window ended at a chunk boundary.',
      nextEligibleAt: nextMaintenanceWindowStart(now, params.maintenanceWindow),
    };
  }
  if (params.targetDbId) {
    const dueScheduled = await params.prisma.queryExecution.findFirst({
      where: {
        id: { not: params.executionId },
        frozenTargetDbId: params.targetDbId,
        status: 'QUEUED',
        scheduledAt: { lte: now },
        assessment: { riskLevel: { in: SERIALIZED_RISK_LEVELS } },
      },
      orderBy: { scheduledAt: 'asc' },
      select: { id: true, scheduledAt: true },
    });
    if (dueScheduled) {
      return {
        reason: 'PREEMPTED_BY_NEXT_QUERY',
        message: `Preempted by scheduled execution ${dueScheduled.id}.`,
        nextEligibleAt: new Date(Date.now() + QUERY_SCHEDULER_POLICY.schedulerTickMs),
      };
    }
  }
  if (params.healthSnapshot?.status === 'CRITICAL') {
    return {
      reason: 'HIGH_LOAD_TIMEOUT',
      message: 'RDS health is CRITICAL at a chunk boundary.',
      nextEligibleAt: new Date(Date.now() + QUERY_SCHEDULER_POLICY.schedulerTickMs),
    };
  }
  return null;
}

function readPrimaryKeyValues(rows: unknown[], columnName: string): Array<string | number> {
  const out: Array<string | number> = [];
  for (const row of rows) {
    if (!isRecord(row)) continue;
    const value = row[columnName];
    if (typeof value === 'string' || typeof value === 'number') {
      out.push(value);
    } else if (typeof value === 'bigint') {
      out.push(value.toString());
    } else if (value instanceof Date) {
      out.push(value.toISOString());
    }
  }
  return out;
}

interface SerializationContext {
  executionId: string;
  targetDbId: string;
  scheduledAt: Date | null;
  isRescheduled: boolean;
}

type SerializationGate =
  | { canStart: true }
  | {
      canStart: false;
      reason: 'running' | 'fifo' | 'scheduled-priority' | 'cooldown';
      deferMs: number;
    };

/**
 * Decides whether this HIGH/MEDIUM/CRITICAL execution can start RIGHT NOW
 * on its target DB, or whether it needs to wait. Three blockers:
 *
 *   1. running  — another HIGH/MED/CRITICAL on the same DB is already RUNNING.
 *                 We can't predict when it'll finish, so re-check in 30s.
 *   2. fifo     — an earlier-scheduled QUEUED HIGH/MED/CRITICAL on the same
 *                 DB hasn't started yet. Same 30s defer; it'll claim first
 *                 when BullMQ delivers it.
 *   3. cooldown — a HIGH/MED/CRITICAL on the same DB completed less than 60s
 *                 ago. Wait out the exact remaining cooldown.
 *
 * The 30s recheck interval is bounded above by the stalled-execution reaper
 * (1h past scheduledAt), so a permanently-stuck queue can't loop forever.
 */
async function checkSerializationGate(
  prisma: PrismaClient,
  ctx: SerializationContext,
): Promise<SerializationGate> {
  // 1. Anything currently RUNNING on this DB blocks us.
  const running = await prisma.queryExecution.findFirst({
    where: {
      frozenTargetDbId: ctx.targetDbId,
      status: 'RUNNING',
      id: { not: ctx.executionId },
      assessment: { riskLevel: { in: SERIALIZED_RISK_LEVELS } },
    },
    select: { id: true },
  });
  if (running) {
    return { canStart: false, reason: 'running', deferMs: SERIALIZATION_RECHECK_MS };
  }

  // Rescheduled retries are background catch-up work. Any fresh scheduled job
  // due now on the same DB gets priority, regardless of the retry's original
  // scheduledAt timestamp.
  if (ctx.isRescheduled) {
    const dueScheduled = await prisma.queryExecution.findFirst({
      where: {
        frozenTargetDbId: ctx.targetDbId,
        status: 'QUEUED',
        id: { not: ctx.executionId },
        scheduledAt: { lte: new Date() },
        assessment: { riskLevel: { in: SERIALIZED_RISK_LEVELS } },
      },
      orderBy: { scheduledAt: 'asc' },
      select: { id: true, scheduledAt: true },
    });
    if (dueScheduled) {
      return { canStart: false, reason: 'scheduled-priority', deferMs: SERIALIZATION_RECHECK_MS };
    }
  }

  // 2. Any QUEUED HIGH/MED/CRITICAL with an EARLIER scheduledAt has priority.
  //    Compares against this row's own scheduledAt; ties (same scheduledAt) are
  //    broken by Prisma row id non-determinism, which is acceptable — at that
  //    granularity either one running first is fine, the other waits 30s.
  if (ctx.scheduledAt) {
    const earlier = await prisma.queryExecution.findFirst({
      where: {
        frozenTargetDbId: ctx.targetDbId,
        status: 'QUEUED',
        id: { not: ctx.executionId },
        scheduledAt: { lt: ctx.scheduledAt },
        assessment: { riskLevel: { in: SERIALIZED_RISK_LEVELS } },
      },
      orderBy: { scheduledAt: 'asc' },
      select: { id: true, scheduledAt: true },
    });
    if (earlier) {
      return { canStart: false, reason: 'fifo', deferMs: SERIALIZATION_RECHECK_MS };
    }
  }

  // 3. RDS stabilization: 60s after the most recent HIGH/MED/CRITICAL
  //    completion (COMPLETED or FAILED) on this DB. We wait out the exact
  //    remaining cooldown rather than blindly deferring 60s.
  const cooldownCutoff = new Date(Date.now() - POST_COMPLETION_COOLDOWN_MS);
  const recent = await prisma.queryExecution.findFirst({
    where: {
      frozenTargetDbId: ctx.targetDbId,
      status: { in: ['COMPLETED', 'FAILED'] },
      completedAt: { gt: cooldownCutoff },
      id: { not: ctx.executionId },
      assessment: { riskLevel: { in: SERIALIZED_RISK_LEVELS } },
    },
    orderBy: { completedAt: 'desc' },
    select: { completedAt: true },
  });
  if (recent?.completedAt) {
    const elapsed = Date.now() - recent.completedAt.getTime();
    const deferMs = POST_COMPLETION_COOLDOWN_MS - elapsed;
    if (deferMs > 0) {
      return { canStart: false, reason: 'cooldown', deferMs };
    }
  }

  return { canStart: true };
}

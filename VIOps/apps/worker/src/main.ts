import { loadConfig } from '@scandrix/config';
import { createLogger } from '@scandrix/logger';
import { PrismaClient } from '@scandrix/db';
import { createConnection } from './redis.js';
import { startCloneWorker } from './processors/clone.processor.js';
import { startScanWorker } from './processors/scan.processor.js';
import { startParseWorker } from './processors/parse.processor.js';
import { startInspectWorker } from './processors/inspect.processor.js';
import { startDriftWorker } from './processors/drift.processor.js';
import { startAnalyzeWorker } from './processors/analyze.processor.js';
import { startOptimizeWorker } from './processors/optimize.processor.js';
import { startExecuteWorker } from './processors/execute.processor.js';
import { startStalledExecutionReaper } from './processors/stalled-execution-reaper.js';
import {
  createCloudWatchRdsHealthService,
  createDevRdsHealthService,
  type RdsHealthThresholds,
} from './rds-health.js';

/**
 * Hard ceiling on graceful shutdown. If in-flight jobs take longer than this
 * the orchestrator (k8s, systemd, etc.) was about to SIGKILL us anyway —
 * force-exit so the next instance can start cleanly. Tuned to be just under
 * a typical k8s `terminationGracePeriodSeconds` of 60s.
 */
const SHUTDOWN_HARD_DEADLINE_MS = 45_000;

async function main() {
  const config = loadConfig();
  const log = createLogger({ name: 'scandrix-worker', level: config.LOG_LEVEL });

  // Worker pool is small on purpose: the worker holds at most ~8 concurrent
  // Prisma connections (one per worker type) at a time, so we don't need
  // the API-sized pool. Smaller pool also means RDS has more headroom for
  // the API.
  const workerPoolLimit = Math.min(config.DATABASE_POOL_LIMIT ?? 10, 10);
  const prisma = new PrismaClient({
    datasources: {
      db: { url: withConnectionLimit(config.DATABASE_URL, workerPoolLimit) },
    },
  });
  await prisma.$connect();
  log.info({ poolLimit: workerPoolLimit }, 'Worker bootstrapped: Prisma connected.');

  const connection = createConnection(config.REDIS_URL);
  const healthThresholds: RdsHealthThresholds & { lockWaitHighWatermarkMs: number } = {
    cpuWarningPercent: config.RDS_CPU_WARNING_PERCENT,
    cpuCriticalPercent: config.RDS_CPU_CRITICAL_PERCENT,
    freeableMemoryWarningBytes: config.RDS_FREEABLE_MEMORY_WARNING_BYTES,
    freeableMemoryCriticalBytes: config.RDS_FREEABLE_MEMORY_CRITICAL_BYTES,
    connectionsWarning: config.RDS_CONNECTIONS_WARNING,
    connectionsCritical: config.RDS_CONNECTIONS_CRITICAL,
    readIopsWarning: config.RDS_READ_IOPS_WARNING,
    readIopsCritical: config.RDS_READ_IOPS_CRITICAL,
    writeIopsWarning: config.RDS_WRITE_IOPS_WARNING,
    writeIopsCritical: config.RDS_WRITE_IOPS_CRITICAL,
    diskQueueDepthWarning: config.RDS_DISK_QUEUE_DEPTH_WARNING,
    diskQueueDepthCritical: config.RDS_DISK_QUEUE_DEPTH_CRITICAL,
    lockWaitsWarning: config.RDS_LOCK_WAITS_WARNING,
    lockWaitsCritical: config.RDS_LOCK_WAITS_CRITICAL,
    lockWaitHighWatermarkMs: config.RDS_LOCK_WAIT_HIGH_WATERMARK_MS,
  };
  const healthService =
    config.RDS_HEALTH_PROVIDER === 'CLOUDWATCH'
      ? (() => {
          log.info({ provider: 'cloudwatch' }, 'RDS health provider configured.');
          return createCloudWatchRdsHealthService({
            lookbackMinutes: config.RDS_CLOUDWATCH_LOOKBACK_MINUTES,
            thresholds: healthThresholds,
          });
        })()
      : createDevRdsHealthService();
  const workers = [
    startCloneWorker({ connection, prisma, log }),
    startScanWorker({ connection, prisma, log }),
    startParseWorker({ connection, prisma, log }),
    startInspectWorker({ connection, prisma, log }),
    startDriftWorker({ connection, prisma, log }),
    startAnalyzeWorker({ connection, prisma, log }),
    startOptimizeWorker({ connection, prisma, log }),
    startExecuteWorker({
      connection,
      prisma,
      log,
      healthService,
      healthThresholds,
      maintenanceWindow: {
        startHour: config.MAINTENANCE_WINDOW_START_HOUR,
        endHour: config.MAINTENANCE_WINDOW_END_HOUR,
      },
    }),
  ];

  // Stalled-execution reaper runs in this same process — cheap (one query
  // every couple of minutes) and keeps the failure mode self-healing.
  const reaper = startStalledExecutionReaper({ prisma, log });

  log.info(
    'Worker started: listening on repo.clone, repo.scan, repo.parse, db.inspect, drift.detect, query.analyze, optimize, query.execute',
  );

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) {
      log.warn({ signal }, 'Already shutting down — ignoring repeat signal.');
      return;
    }
    shuttingDown = true;
    log.info({ signal }, 'Shutting down worker — draining in-flight jobs...');

    // Hard deadline: if drain hangs (e.g. a 10-minute ALTER TABLE in flight
    // and the operator wants us out), force-exit before the orchestrator
    // sends SIGKILL. Without this we'd be killed mid-DB-update with no
    // chance to update the row's status, leaving it RUNNING for the reaper.
    const deadline = setTimeout(() => {
      log.error(
        { deadlineMs: SHUTDOWN_HARD_DEADLINE_MS },
        'Shutdown deadline hit — forcing exit. Any in-flight job will be reaped on the next worker start.',
      );
      process.exit(1);
    }, SHUTDOWN_HARD_DEADLINE_MS);
    deadline.unref();

    try {
      // worker.close() drains by default (waits for current job to finish).
      // We pass no arg so BullMQ uses its built-in drain.
      await Promise.all(workers.map((w) => w.close()));
      reaper.stop();
      await prisma.$disconnect();
      await connection.quit();
      log.info('Worker shut down cleanly.');
      process.exit(0);
    } catch (err) {
      log.error({ err }, 'Error during shutdown — exiting nonzero.');
      process.exit(1);
    }
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
  // Last-resort handlers: log + exit so a single rogue throw doesn't leave
  // the worker in a half-broken state. nodejs default behaviour is process
  // exit but logging the diagnostic is more useful.
  process.on('uncaughtException', (err) => {
    log.fatal({ err }, 'Uncaught exception in worker — exiting.');
    process.exit(1);
  });
  process.on('unhandledRejection', (reason) => {
    log.fatal({ reason }, 'Unhandled promise rejection in worker — exiting.');
    process.exit(1);
  });
}

function withConnectionLimit(rawUrl: string, limit: number): string {
  try {
    const url = new URL(rawUrl);
    if (!url.searchParams.has('connection_limit')) {
      url.searchParams.set('connection_limit', String(limit));
    }
    return url.toString();
  } catch {
    return rawUrl;
  }
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error('Fatal worker bootstrap error:', err);
  process.exit(1);
});

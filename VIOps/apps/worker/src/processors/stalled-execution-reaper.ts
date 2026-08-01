import type { PrismaClient } from '@scandrix/db';
import type { Logger } from '@scandrix/logger';

/**
 * Stalled-execution reaper. Runs in-process on the worker (not a BullMQ
 * job — we don't want a queue/redis hiccup to also break the reaper).
 *
 * Failure modes it fixes:
 *   - Worker SIGKILL'd mid-execution → row stuck in RUNNING forever
 *   - BullMQ Redis crash before COMPLETED/FAILED commit → same
 *   - QUEUED execution whose delayed-job timer was lost (Redis flush) → row
 *     never runs and never fails
 *
 * Approach: every REAP_INTERVAL_MS, sweep two queries:
 *   1. status=RUNNING AND startedAt < now - RUNNING_THRESHOLD_MS → FAILED
 *      with errorMessage "Reaped: worker did not complete this run within
 *      the expected window. Re-submit if needed."
 *   2. status=QUEUED AND scheduledAt < now - QUEUED_THRESHOLD_MS → FAILED
 *      with errorMessage about the dropped schedule.
 *
 * Both use a status precondition in the WHERE clause so a worker that just
 * happens to complete the row at the same moment doesn't get clobbered.
 *
 * RUNNING threshold is set generous (30 min) to accommodate slow DDL on
 * big tables. QUEUED threshold (60 min past scheduledAt) catches dropped
 * delayed jobs.
 */
const REAP_INTERVAL_MS = 60_000;
const RUNNING_THRESHOLD_MS = 30 * 60_000;
const QUEUED_THRESHOLD_MS = 60 * 60_000;

const REAP_RUNNING_MESSAGE =
  'Reaped: this execution was marked RUNNING but the worker did not finish within 30 minutes (likely a worker crash or DB hang). Re-submit if needed.';

const REAP_QUEUED_MESSAGE =
  'Reaped: this execution was QUEUED past its scheduled run time but never picked up (likely a dropped delayed job). Re-submit if needed.';

export interface StalledReaperHandle {
  stop(): void;
}

export function startStalledExecutionReaper({
  prisma,
  log,
}: {
  prisma: PrismaClient;
  log: Logger;
}): StalledReaperHandle {
  let timer: NodeJS.Timeout | null = null;
  let running = false;

  const tick = async (): Promise<void> => {
    if (running) return; // Skip overlapping ticks if the previous run is slow.
    running = true;
    try {
      const now = Date.now();
      const runningCutoff = new Date(now - RUNNING_THRESHOLD_MS);
      const queuedCutoff = new Date(now - QUEUED_THRESHOLD_MS);

      // Race-safe via status precondition: only flip rows still in the
      // bad state. If a worker just COMPLETED the row, count is 0 and we
      // don't disturb it.
      const reapedRunning = await prisma.queryExecution.updateMany({
        where: { status: 'RUNNING', startedAt: { lt: runningCutoff } },
        data: {
          status: 'FAILED',
          completedAt: new Date(),
          errorMessage: REAP_RUNNING_MESSAGE,
        },
      });

      const reapedQueued = await prisma.queryExecution.updateMany({
        where: {
          status: 'QUEUED',
          scheduledAt: { lt: queuedCutoff },
        },
        data: {
          status: 'FAILED',
          completedAt: new Date(),
          errorMessage: REAP_QUEUED_MESSAGE,
        },
      });

      if (reapedRunning.count > 0 || reapedQueued.count > 0) {
        log.warn(
          { running: reapedRunning.count, queued: reapedQueued.count },
          'Stalled-execution reaper: flipped abandoned rows to FAILED.',
        );
      }
    } catch (err) {
      // Never let a reaper failure crash the worker process. Log + move on;
      // the next tick will try again.
      log.error({ err }, 'Stalled-execution reaper tick failed.');
    } finally {
      running = false;
    }
  };

  // Initial tick after a short delay so workers + DB pool have settled.
  const initial = setTimeout(() => void tick(), 10_000);
  timer = setInterval(() => void tick(), REAP_INTERVAL_MS);
  // unref so a hanging timer doesn't prevent shutdown.
  initial.unref();
  timer.unref();

  log.info(
    {
      intervalMs: REAP_INTERVAL_MS,
      runningThresholdMs: RUNNING_THRESHOLD_MS,
      queuedThresholdMs: QUEUED_THRESHOLD_MS,
    },
    'Stalled-execution reaper started.',
  );

  return {
    stop(): void {
      clearTimeout(initial);
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}

import { Queue, Worker, type ConnectionOptions } from 'bullmq';
import type { PrismaClient } from '@scandrix/db';
import type { Logger } from '@scandrix/logger';
import {
  QUEUE_NAMES,
  JOB_DEFAULTS,
  type CloneJobPayload,
  type ScanJobPayload,
} from '@scandrix/shared-types';
import { cloneOrUpdate } from '../git-client.js';
import { makeScanLogger } from '../scan-log.js';

export interface StartArgs {
  connection: ConnectionOptions;
  prisma: PrismaClient;
  log: Logger;
}

/**
 * The clone worker:
 *   1. Marks the scan as CLONING.
 *   2. Resolves the repo + credential ref.
 *   3. Calls git to clone or fast-forward into the workspace.
 *   4. Stores the commit sha + workspace path on the scan.
 *   5. Enqueues a SCAN job.
 */
export function startCloneWorker({ connection, prisma, log }: StartArgs): Worker<CloneJobPayload> {
  const scanQueue = new Queue<ScanJobPayload>(QUEUE_NAMES.REPO_SCAN, { connection });

  const worker = new Worker<CloneJobPayload>(
    QUEUE_NAMES.REPO_CLONE,
    async (job) => {
      const scanLog = makeScanLogger({ prisma, scanId: job.data.scanId, base: log });

      const scan = await prisma.scan.findUnique({ where: { id: job.data.scanId } });
      if (!scan) throw new Error(`Scan ${job.data.scanId} not found.`);
      const repo = await prisma.repository.findUnique({ where: { id: job.data.repositoryId } });
      if (!repo) throw new Error(`Repository ${job.data.repositoryId} not found.`);

      await prisma.scan.update({
        where: { id: scan.id },
        data: { status: 'CLONING', startedAt: scan.startedAt ?? new Date() },
      });
      await scanLog.log('info', `Cloning ${repo.fullName}@${scan.branch}`, {
        cloneUrl: repo.cloneUrl,
      });

      const outcome = await cloneOrUpdate({
        prisma,
        repoFullName: repo.fullName,
        cloneUrl: repo.cloneUrl,
        branch: scan.branch,
        credentialRef: repo.authCredentialRef,
        workspaceKey: repo.id,
      });

      await prisma.scan.update({
        where: { id: scan.id },
        data: {
          workspacePath: outcome.workspacePath,
          commitSha: outcome.commitSha,
          status: 'SCANNING',
        },
      });
      await prisma.repository.update({
        where: { id: repo.id },
        data: { lastSyncedAt: new Date() },
      });
      await scanLog.log('info', `Clone complete @ ${outcome.commitSha.substring(0, 8)}`, {
        workspacePath: outcome.workspacePath,
      });

      await scanQueue.add(
        'scan',
        { scanId: scan.id },
        { ...JOB_DEFAULTS, jobId: `scan-${scan.id}` },
      );
    },
    { connection, concurrency: 2 },
  );

  attachLifecycleHandlers(worker, prisma, log, 'clone');
  return worker;
}

function attachLifecycleHandlers(
  worker: Worker<CloneJobPayload>,
  prisma: PrismaClient,
  log: Logger,
  label: string,
) {
  worker.on('failed', async (job, err) => {
    log.error({ err, jobId: job?.id, label }, 'Job failed');
    const scanId = job?.data?.scanId;
    if (!scanId) return;
    // Only mark FAILED after BullMQ retries exhausted.
    if (job && job.attemptsMade < (job.opts.attempts ?? 1)) return;
    await prisma.scan
      .update({
        where: { id: scanId },
        data: { status: 'FAILED', errorMessage: err.message, completedAt: new Date() },
      })
      .catch(() => undefined);
  });
}

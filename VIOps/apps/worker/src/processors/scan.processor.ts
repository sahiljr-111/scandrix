import { Queue, Worker, type ConnectionOptions } from 'bullmq';
import type { PrismaClient } from '@scandrix/db';
import type { Logger } from '@scandrix/logger';
import {
  QUEUE_NAMES,
  JOB_DEFAULTS,
  type ScanJobPayload,
  type ParseJobPayload,
} from '@scandrix/shared-types';
import { scanRepository } from '@scandrix/repo-scanner';
import { makeScanLogger } from '../scan-log.js';
import { triggerPostParseJobs } from '../trigger-post-parse.js';

export interface StartArgs {
  connection: ConnectionOptions;
  prisma: PrismaClient;
  log: Logger;
}

/**
 * The scan worker walks the cloned repo to find services, persists them, and
 * fans out one PARSE job per service that has Sequelize + a models directory.
 *
 * Services without Sequelize OR without a models dir are still persisted (so
 * the UI can show them) but no parse job is enqueued for them — there's
 * nothing to parse.
 */
export function startScanWorker({ connection, prisma, log }: StartArgs): Worker<ScanJobPayload> {
  const parseQueue = new Queue<ParseJobPayload>(QUEUE_NAMES.REPO_PARSE, { connection });

  const worker = new Worker<ScanJobPayload>(
    QUEUE_NAMES.REPO_SCAN,
    async (job) => {
      const scanLog = makeScanLogger({ prisma, scanId: job.data.scanId, base: log });
      const scan = await prisma.scan.findUnique({ where: { id: job.data.scanId } });
      if (!scan) throw new Error(`Scan ${job.data.scanId} not found.`);
      if (!scan.workspacePath) throw new Error('Scan has no workspace path; clone step failed.');

      await scanLog.log('info', `Scanning repository tree at ${scan.workspacePath}`);

      const result = await scanRepository({ rootDir: scan.workspacePath });

      await scanLog.log('info', `Detected ${result.services.length} service(s).`, {
        filesScanned: result.filesScanned,
        durationMs: result.durationMs,
      });

      // Persist services and queue parse jobs for those with Sequelize + models dir.
      let parseJobsQueued = 0;
      for (const svc of result.services) {
        const created = await prisma.service.create({
          data: {
            scanId: scan.id,
            name: svc.name,
            relativePath: svc.relativePath,
            packageJsonName: svc.packageJson.name,
            packageJsonVersion: svc.packageJson.version,
            nodeEngine: svc.packageJson.nodeEngine,
            hasSequelize: svc.sequelize.detected,
            sequelizeVersion: svc.sequelize.minVersion,
            modelsDirPath: svc.modelsDirRelativePath,
            migrationsDirPath: svc.migrationsDirRelativePath,
            dbConfigPaths: svc.dbConfigRelativePaths,
          },
        });

        if (svc.sequelize.detected && svc.modelsDirRelativePath) {
          await parseQueue.add(
            'parse',
            { scanId: scan.id, serviceId: created.id },
            { ...JOB_DEFAULTS, jobId: `parse-${scan.id}-${created.id}` },
          );
          parseJobsQueued++;
        }
      }

      // Update scan: if we queued parse jobs, status stays SCANNING -> PARSING.
      // If no parse jobs queued (no services have Sequelize), this scan is done.
      const allServicesCount = result.services.length;
      const sequelizeServicesCount = result.services.filter(
        (s) => s.sequelize.detected && s.modelsDirRelativePath,
      ).length;

      if (parseJobsQueued === 0) {
        await prisma.scan.update({
          where: { id: scan.id },
          data: {
            status: 'COMPLETED',
            completedAt: new Date(),
            stats: {
              filesScanned: result.filesScanned,
              servicesDetected: allServicesCount,
              modelsDetected: 0,
              columnsDetected: 0,
              indexesDetected: 0,
              durationMs: result.durationMs,
            },
          },
        });
        await scanLog.log('info', 'Scan complete: no Sequelize services detected.');
        // Phase 2+3: still trigger post-parse jobs — drift may report
        // EXTRA_TABLE for every DB table, and query analysis runs against
        // every file regardless of model presence.
        await triggerPostParseJobs({ connection, prisma, log, scanId: scan.id }).catch(
          (err: unknown) =>
            log.error({ err, scanId: scan.id }, 'Failed to trigger post-parse jobs'),
        );
      } else {
        await prisma.scan.update({
          where: { id: scan.id },
          data: {
            status: 'PARSING',
            stats: {
              filesScanned: result.filesScanned,
              servicesDetected: allServicesCount,
              sequelizeServicesDetected: sequelizeServicesCount,
              modelsDetected: 0,
              columnsDetected: 0,
              indexesDetected: 0,
              durationMs: result.durationMs,
            },
          },
        });
        await scanLog.log(
          'info',
          `Enqueued ${parseJobsQueued} parse job(s) across ${sequelizeServicesCount} Sequelize service(s).`,
        );
      }
    },
    { connection, concurrency: 4 },
  );

  worker.on('failed', async (job, err) => {
    log.error({ err, jobId: job?.id }, 'Scan job failed');
    const scanId = job?.data?.scanId;
    if (!scanId) return;
    if (job && job.attemptsMade < (job.opts.attempts ?? 1)) return;
    await prisma.scan
      .update({
        where: { id: scanId },
        data: { status: 'FAILED', errorMessage: err.message, completedAt: new Date() },
      })
      .catch(() => undefined);
  });

  return worker;
}

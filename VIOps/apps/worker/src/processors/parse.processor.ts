import path from 'node:path';
import { Worker, type ConnectionOptions } from 'bullmq';
import type { Prisma, PrismaClient } from '@scandrix/db';
import type { Logger } from '@scandrix/logger';
import { QUEUE_NAMES, type ParseJobPayload } from '@scandrix/shared-types';
import { parseModelsDirectory } from '@scandrix/sequelize-parser';
import { makeScanLogger } from '../scan-log.js';
import { triggerPostParseJobs } from '../trigger-post-parse.js';

type JsonIn = Prisma.InputJsonValue;

export interface StartArgs {
  connection: ConnectionOptions;
  prisma: PrismaClient;
  log: Logger;
}

/**
 * The parse worker reads a service's models directory, runs the Babel AST
 * parser, and persists models/columns/indexes.
 *
 * When all parse jobs for a scan are complete, this worker also flips the scan
 * to COMPLETED. We detect "last parse job" by checking remaining QUEUED/ACTIVE
 * parse jobs for the scan in the DB — simpler than coordinating via Redis.
 */
export function startParseWorker({ connection, prisma, log }: StartArgs): Worker<ParseJobPayload> {
  const worker = new Worker<ParseJobPayload>(
    QUEUE_NAMES.REPO_PARSE,
    async (job) => {
      const scanLog = makeScanLogger({ prisma, scanId: job.data.scanId, base: log });
      const service = await prisma.service.findUnique({ where: { id: job.data.serviceId } });
      if (!service) throw new Error(`Service ${job.data.serviceId} not found.`);
      const scan = await prisma.scan.findUnique({ where: { id: service.scanId } });
      if (!scan) throw new Error(`Scan ${service.scanId} not found.`);
      if (!scan.workspacePath) throw new Error('Scan workspacePath missing.');
      if (!service.modelsDirPath) throw new Error('Service has no models dir.');

      const modelsAbsPath = path.join(scan.workspacePath, service.modelsDirPath);
      await scanLog.log('info', `Parsing models in ${service.modelsDirPath}`, {
        serviceId: service.id,
      });

      const result = await parseModelsDirectory({
        modelsDir: modelsAbsPath,
        baseDir: scan.workspacePath,
      });

      let modelsCount = 0;
      let columnsCount = 0;
      let indexesCount = 0;

      for (const m of result.models) {
        const created = await prisma.sequelizeModel.create({
          data: {
            serviceId: service.id,
            modelName: m.modelName,
            tableName: m.tableName,
            filePath: m.filePath,
            definitionStyle: m.definitionStyle,
            timestamps: m.timestamps,
            paranoid: m.paranoid,
            underscored: m.underscored,
            freezeTableName: m.freezeTableName,
            schemaName: m.schemaName,
            warnings: m.warnings as unknown as JsonIn,
            columns: {
              create: m.columns.map((c) => ({
                fieldName: c.fieldName,
                columnName: c.columnName,
                rawType: c.rawType,
                normalizedType: c.type as unknown as JsonIn,
                allowNull: c.allowNull,
                primaryKey: c.primaryKey,
                unique: c.unique as unknown as JsonIn,
                autoIncrement: c.autoIncrement,
                defaultValueRaw: c.defaultValueRaw,
                defaultValueKind: c.defaultValueKind,
                comment: c.comment,
                references: c.references as unknown as JsonIn,
                validations: c.validations as unknown as JsonIn,
              })),
            },
            indexes: {
              create: m.indexes.map((i) => ({
                name: i.name,
                fields: i.fields,
                unique: i.unique,
                using: i.using,
                type: i.type,
              })),
            },
          },
        });
        modelsCount++;
        columnsCount += m.columns.length;
        indexesCount += m.indexes.length;
        void created;
      }

      for (const f of result.failures) {
        await scanLog.log('warn', `Failed to parse ${f.filePath}: ${f.error}`);
      }

      await prisma.service.update({
        where: { id: service.id },
        data: { parsedAt: new Date() },
      });

      await scanLog.log(
        'info',
        `Parsed ${modelsCount} model(s), ${columnsCount} column(s), ${indexesCount} index(es) from ${service.relativePath || '<root>'}.`,
      );

      await maybeCompleteScan(prisma, scan.id, log, connection);
    },
    { connection, concurrency: 4 },
  );

  worker.on('failed', async (job, err) => {
    log.error({ err, jobId: job?.id }, 'Parse job failed');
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

/**
 * Marks the scan COMPLETED once every parse-eligible service has parsedAt set.
 * Eligible = hasSequelize && modelsDirPath != null. This matches the criterion
 * used in the scan processor when fanning out parse jobs.
 */
async function maybeCompleteScan(
  prisma: PrismaClient,
  scanId: string,
  log: Logger,
  connection: ConnectionOptions,
): Promise<void> {
  const pendingCount = await prisma.service.count({
    where: { scanId, hasSequelize: true, modelsDirPath: { not: null }, parsedAt: null },
  });
  if (pendingCount > 0) return;

  const stats = await aggregateStats(prisma, scanId);
  // Preserve filesScanned and any other fields the scan processor wrote earlier.
  const existing = await prisma.scan.findUnique({ where: { id: scanId }, select: { stats: true } });
  const merged = {
    ...((existing?.stats as Record<string, unknown> | null) ?? {}),
    ...stats,
  };
  await prisma.scan.update({
    where: { id: scanId },
    data: { status: 'COMPLETED', completedAt: new Date(), stats: merged },
  });
  log.info({ scanId }, 'Scan completed.');

  // Phase 2+3: fan out per-target-DB inspection AND a single query analysis.
  await triggerPostParseJobs({ connection, prisma, log, scanId }).catch((err) => {
    log.error({ err, scanId }, 'Failed to trigger post-parse jobs; scan stays COMPLETED.');
  });
}

async function aggregateStats(prisma: PrismaClient, scanId: string) {
  const services = await prisma.service.count({ where: { scanId } });
  const models = await prisma.sequelizeModel.count({
    where: { service: { scanId } },
  });
  const columns = await prisma.sequelizeColumn.count({
    where: { model: { service: { scanId } } },
  });
  const indexes = await prisma.sequelizeIndex.count({
    where: { model: { service: { scanId } } },
  });

  return {
    servicesDetected: services,
    modelsDetected: models,
    columnsDetected: columns,
    indexesDetected: indexes,
  };
}

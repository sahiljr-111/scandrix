import { Worker, type ConnectionOptions } from 'bullmq';
import type { Prisma, PrismaClient } from '@scandrix/db';
import type { Logger } from '@scandrix/logger';
import { analyzeRepository, type QueryFindingOutput } from '@scandrix/query-analyzer';
import {
  QUEUE_NAMES,
  type AnalyzeJobPayload,
  type QueryFindingCategory,
  type QueryFindingSeverity,
} from '@scandrix/shared-types';
import { makeScanLogger } from '../scan-log.js';

type JsonIn = Prisma.InputJsonValue;

const ZERO_SEVERITY: Record<QueryFindingSeverity, number> = {
  CRITICAL: 0,
  HIGH: 0,
  MEDIUM: 0,
  LOW: 0,
  INFO: 0,
};

export interface StartArgs {
  connection: ConnectionOptions;
  prisma: PrismaClient;
  log: Logger;
}

/**
 * Walks the cloned workspace, runs the query analyzer, and persists findings.
 * Triggered automatically when a scan completes (in parallel with the inspect
 * chain); never modifies the analyzed code, never executes any SQL it finds.
 */
export function startAnalyzeWorker({ connection, prisma, log }: StartArgs): Worker<AnalyzeJobPayload> {
  const worker = new Worker<AnalyzeJobPayload>(
    QUEUE_NAMES.QUERY_ANALYZE,
    async (job) => {
      const analysis = await prisma.queryAnalysis.findUnique({
        where: { id: job.data.analysisId },
        include: { scan: true },
      });
      if (!analysis) throw new Error(`QueryAnalysis ${job.data.analysisId} not found.`);
      if (!analysis.scan.workspacePath) {
        throw new Error(`Scan ${analysis.scanId} has no workspacePath — clone step missing.`);
      }

      const scanLog = makeScanLogger({ prisma, scanId: analysis.scanId, base: log });

      await prisma.queryAnalysis.update({
        where: { id: analysis.id },
        data: { status: 'RUNNING', startedAt: new Date() },
      });
      await scanLog.log('info', `Analyzing queries in workspace ${analysis.scan.workspacePath}`);

      const schemaEntities = await prisma.sequelizeModel.findMany({
        where: { service: { scanId: analysis.scanId } },
        select: { modelName: true, tableName: true },
      });

      const result = await analyzeRepository({
        rootDir: analysis.scan.workspacePath,
        schemaEntities: schemaEntities.map((m) => ({
          modelName: m.modelName,
          tableName: m.tableName,
        })),
      });

      // Idempotency on retry: clear any prior findings for this analysis.
      await prisma.queryFinding.deleteMany({ where: { analysisId: analysis.id } });

      if (result.findings.length > 0) {
        // Chunk createMany so single mysql packets stay under 4MB on big repos.
        const chunkSize = 500;
        for (let i = 0; i < result.findings.length; i += chunkSize) {
          const chunk = result.findings.slice(i, i + chunkSize);
          await prisma.queryFinding.createMany({
            data: chunk.map(toRow(analysis.id)),
          });
        }
      }

      const counts = countBy(result.findings);
      await prisma.queryAnalysis.update({
        where: { id: analysis.id },
        data: {
          status: 'COMPLETED',
          completedAt: new Date(),
          findingsTotal: result.findings.length,
          bySeverity: counts.bySeverity as unknown as JsonIn,
          byCategory: counts.byCategory as unknown as JsonIn,
          filesAnalyzed: result.filesAnalyzed,
          filesSkipped: result.filesSkipped,
        },
      });

      await scanLog.log(
        'info',
        `Query analysis complete: ${result.findings.length} finding(s) across ${result.filesAnalyzed} file(s). ` +
          `CRITICAL=${counts.bySeverity.CRITICAL} HIGH=${counts.bySeverity.HIGH} ` +
          `MEDIUM=${counts.bySeverity.MEDIUM} LOW=${counts.bySeverity.LOW} INFO=${counts.bySeverity.INFO}`,
      );
    },
    {
      connection,
      concurrency: 2,
      // Babel-parsing a large monorepo can exceed 30s; bump the lock.
      lockDuration: 5 * 60 * 1000,
      stalledInterval: 30 * 1000,
    },
  );

  worker.on('failed', async (job, err) => {
    log.error({ err, jobId: job?.id }, 'Analyze job failed');
    const analysisId = job?.data?.analysisId;
    if (!analysisId) return;
    if (job && job.attemptsMade < (job.opts.attempts ?? 1)) return;
    await prisma.queryAnalysis
      .update({
        where: { id: analysisId },
        data: { status: 'FAILED', errorMessage: err.message, completedAt: new Date() },
      })
      .catch(() => undefined);
  });

  return worker;
}

function toRow(analysisId: string) {
  return (f: QueryFindingOutput) => ({
    analysisId,
    severity: f.severity,
    category: f.category,
    filePath: f.filePath,
    lineNumber: f.lineNumber,
    columnNumber: f.columnNumber,
    methodName: f.methodName,
    receiverName: f.receiverName,
    snippet: f.snippet,
    sqlText: f.sqlText,
    message: f.message,
    recommendation: f.recommendation,
  });
}

function countBy(findings: QueryFindingOutput[]) {
  const bySeverity: Record<QueryFindingSeverity, number> = { ...ZERO_SEVERITY };
  const byCategory: Partial<Record<QueryFindingCategory, number>> = {};
  for (const f of findings) {
    bySeverity[f.severity]++;
    byCategory[f.category] = (byCategory[f.category] ?? 0) + 1;
  }
  return { bySeverity, byCategory };
}

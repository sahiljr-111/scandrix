import type { PrismaClient } from '@scandrix/db';
import type { Logger } from '@scandrix/logger';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface ScanLogger {
  log(level: LogLevel, message: string, meta?: Record<string, unknown>): Promise<void>;
}

/**
 * Persists structured scan events to BOTH the process logger and the scan_logs
 * table. The DB rows feed the dashboard timeline; the process logger feeds
 * stdout for centralized log aggregation.
 */
export function makeScanLogger(opts: {
  prisma: PrismaClient;
  scanId: string;
  base: Logger;
}): ScanLogger {
  return {
    async log(level, message, meta) {
      const childLog = opts.base.child({ scanId: opts.scanId });
      childLog[level]({ ...meta }, message);
      try {
        await opts.prisma.scanLog.create({
          data: {
            scanId: opts.scanId,
            level,
            message,
            // Prisma's Json column type doesn't accept `Record<string, unknown>`
            // structurally — cast via `unknown` and let the writer side own
            // the shape contract.
            meta: meta as unknown as Parameters<typeof opts.prisma.scanLog.create>[0]['data']['meta'],
          },
        });
      } catch (err) {
        // Don't let DB log failures crash a scan.
        opts.base.error({ err }, 'Failed to persist scan log entry.');
      }
    },
  };
}

import type { ISODateString, UUID } from './common.types.js';
import type { DbEnvironment } from './target-database.types.js';

export type ScanStatus =
  | 'QUEUED'
  | 'CLONING'
  | 'SCANNING'
  | 'PARSING'
  | 'COMPLETED'
  | 'FAILED';

export type ScanTrigger = 'MANUAL' | 'WEBHOOK' | 'SCHEDULED';

export interface ScanStats {
  filesScanned: number;
  servicesDetected: number;
  modelsDetected: number;
  columnsDetected: number;
  indexesDetected: number;
  durationMs: number;
}

export interface ScanRecord {
  id: UUID;
  repositoryId: UUID;
  branch: string;
  commitSha: string | null;
  status: ScanStatus;
  trigger: ScanTrigger;
  environment: DbEnvironment;
  workspacePath: string | null;
  errorMessage: string | null;
  stats: Partial<ScanStats> | null;
  startedAt: ISODateString | null;
  completedAt: ISODateString | null;
  createdAt: ISODateString;
}

export interface CreateScanInput {
  repositoryId: UUID;
  branch?: string;
  trigger?: ScanTrigger;
  environment?: DbEnvironment;
}

export interface ScanLogEntry {
  id: UUID;
  scanId: UUID;
  level: 'debug' | 'info' | 'warn' | 'error';
  message: string;
  meta: Record<string, unknown> | null;
  createdAt: ISODateString;
}

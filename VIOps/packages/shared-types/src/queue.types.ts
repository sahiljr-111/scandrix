/**
 * Cross-process queue contracts. The API enqueues jobs; the worker consumes
 * them. Both sides import from here to guarantee payload shapes match.
 */

export const QUEUE_NAMES = {
  REPO_CLONE: 'repo.clone',
  REPO_SCAN: 'repo.scan',
  REPO_PARSE: 'repo.parse',
  DB_INSPECT: 'db.inspect',
  DRIFT_DETECT: 'drift.detect',
  QUERY_ANALYZE: 'query.analyze',
  OPTIMIZE: 'optimize',
  QUERY_EXECUTE: 'query.execute',
} as const;

export type QueueName = (typeof QUEUE_NAMES)[keyof typeof QUEUE_NAMES];

export interface CloneJobPayload {
  scanId: string;
  repositoryId: string;
}

export interface ScanJobPayload {
  scanId: string;
}

export interface ParseJobPayload {
  scanId: string;
  serviceId: string;
}

export interface InspectJobPayload {
  snapshotId: string;
  /** When inspection was triggered by a completed scan; null for manual runs. */
  scanId: string | null;
  /**
   * Optional whitelist of table names to inspect. When provided, the inspector
   * reads INFORMATION_SCHEMA only for these tables. Used to scope a scan's
   * inspection to tables that actually have Sequelize models, and to refresh
   * a single table after a Scandrix-executed DDL. Empty/undefined = inspect all.
   * Case-insensitive match against TABLE_NAME.
   */
  tableFilter?: string[];
}

export interface DriftJobPayload {
  reportId: string;
}

export interface AnalyzeJobPayload {
  analysisId: string;
  scanId: string;
}

export interface OptimizeJobPayload {
  reportId: string;
}

export interface QueryExecuteJobPayload {
  executionId: string;
}

export const JOB_DEFAULTS = {
  attempts: 3,
  backoff: { type: 'exponential' as const, delay: 5000 },
  removeOnComplete: { count: 1000, age: 60 * 60 * 24 },
  removeOnFail: { count: 5000, age: 60 * 60 * 24 * 7 },
};

import type { QueryRiskLevel } from './query-analyzer.types.js';
import type { RdsResourceType } from './target-database.types.js';

export const QUERY_SCHEDULER_POLICY = {
  serializedRiskLevels: ['MEDIUM', 'HIGH', 'CRITICAL'] as QueryRiskLevel[],
  chunkedRiskLevels: ['MEDIUM', 'HIGH'] as QueryRiskLevel[],
  defaultChunkSize: 10_000,
  minChunkSize: 1_000,
  maxChunkSize: 50_000,
  slotSpacingMs: 60 * 60 * 1000,
  defaultMaxExecutionDurationMs: 2 * 60 * 60 * 1000,
  maintenanceWindowStartHour: 0,
  maintenanceWindowEndHour: 4,
  schedulerTickMs: 30_000,
  postCompletionCooldownMs: 60_000,
  maxRetriesPerMaintenanceWindow: 3,
} as const;

export type QueryChunkOperation = 'SELECT' | 'UPDATE' | 'DELETE';

export type QueryExecutionPauseReason =
  | 'PREEMPTED_BY_NEXT_QUERY'
  | 'MAX_DURATION_REACHED'
  | 'MAINTENANCE_WINDOW_END'
  | 'HIGH_LOAD_TIMEOUT';

export interface QueryChunkPlan {
  kind: 'primary-key-cursor';
  operation: QueryChunkOperation;
  tableName: string;
  tableAlias: string | null;
  primaryKeyColumn: string;
  chunkSize: number;
  estimatedTotalRows: number | null;
  selectIdsSql: string;
  selectRowsSql: string | null;
  applySqlTemplate: string | null;
  pkListToken: string;
}

export interface QueryChunkCheckpoint {
  kind: 'primary-key-cursor';
  tableName: string;
  primaryKeyColumn: string;
  lastCompletedCursor: string | number | null;
  chunkSize: number;
  chunksCompleted: number;
  totalRowsProcessed: number;
  totalExecutionSeconds: number;
}

export interface QueryChunkLogEntry {
  chunkNumber: number;
  cursorStart: string | number | null;
  cursorEnd: string | number | null;
  rowCount: number;
  durationMs: number;
  healthSnapshot: RdsHealthSnapshot | null;
}

export type RdsHealthStatus = 'HEALTHY' | 'WARNING' | 'CRITICAL';

export interface RdsHealthSnapshot {
  status: RdsHealthStatus;
  provider: string;
  checkedAt: string;
  region: string | null;
  resourceType: RdsResourceType | null;
  dbInstanceIdentifier: string | null;
  dbClusterIdentifier: string | null;
  instanceIdentifierForHealth: string | null;
  cpuUtilizationPct: number | null;
  freeableMemoryBytes: number | null;
  readIops: number | null;
  writeIops: number | null;
  diskQueueDepth: number | null;
  databaseConnections: number | null;
  dbLoadAvg: number | null;
  lockWaits: number | null;
  replicaLagSeconds: number | null;
  notes: string[];
}

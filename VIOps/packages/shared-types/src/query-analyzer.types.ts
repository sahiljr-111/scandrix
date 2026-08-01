import type { ISODateString, UUID } from './common.types.js';

export type QueryAssessmentMode = 'NL' | 'SQL';
export type QueryRiskLevel = 'SAFE' | 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
export type QueryIssueSeverity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' | 'INFO';
export type QueryExecutionStatus =
  | 'PENDING'
  | 'PENDING_APPROVAL'
  | 'REJECTED'
  | 'QUEUED'
  | 'RUNNING'
  | 'PAUSED_FOR_LOAD'
  | 'PAUSED_FOR_WINDOW'
  | 'RESCHEDULED'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED';

export interface QueryExecutionCheckpoint {
  /** Opaque checkpoint payload for resumable jobs. */
  cursor: string | null;
  /** Number of records processed so far. */
  processedCount: number;
  /** Batch size used for the current execution. */
  batchSize: number | null;
  /** Free-form metadata for batch execution state. */
  meta: Record<string, unknown> | null;
}

/**
 * Stable machine codes for what the validator flags. Frontend filters and
 * groups by these; never change values without a data migration.
 */
export type QueryIssueCategory =
  // DDL / schema
  | 'TABLE_NOT_FOUND'
  | 'COLUMN_ALREADY_EXISTS'
  | 'COLUMN_NOT_FOUND'
  | 'INDEX_ALREADY_EXISTS'
  | 'INDEX_NOT_FOUND'
  | 'WRONG_DATATYPE'
  | 'OVERSIZED_VARCHAR'
  | 'NULLABLE_FOREIGN_KEY'
  | 'BAD_DEFAULT'
  // DML
  | 'MISSING_WHERE'
  | 'EMPTY_WHERE'
  | 'FULL_TABLE_SCAN'
  | 'NO_INDEX_ON_WHERE_COLUMN'
  | 'OPERATION_ON_LARGE_TABLE'
  | 'LOCK_RISK'
  | 'CARTESIAN_JOIN'
  // General
  | 'UNPARSEABLE_SQL'
  | 'UNKNOWN_TABLE'
  | 'PARSE_WARNING';

export interface QueryEstimatedImpact {
  /** Best-effort estimate from TABLE_ROWS — InnoDB advisory. */
  affectedRows: number | null;
  /** Snapshot of the target table's reported row count. */
  tableRowCount: number | null;
  /** Qualitative lock risk: 'none' | 'short' | 'long'. */
  lockRisk: 'none' | 'short' | 'long' | 'unknown';
  /** Free-text notes. */
  notes: string | null;
}

export interface QueryAssessmentIssueRecord {
  id: UUID;
  assessmentId: UUID;
  severity: QueryIssueSeverity;
  category: QueryIssueCategory | string;
  tableName: string | null;
  columnName: string | null;
  message: string;
  recommendation: string;
  details: Record<string, unknown> | null;
}

export interface QueryAssessmentRecord {
  id: UUID;
  targetDbId: UUID;
  snapshotId: UUID | null;
  mode: QueryAssessmentMode;
  userInput: string;
  intent: string | null;
  generatedSql: string;
  optimizedSql: string | null;
  rollbackSql: string | null;
  riskLevel: QueryRiskLevel;
  safetyScore: number;
  recommendations: string | null;
  estimatedImpact: QueryEstimatedImpact | null;
  executionRecommendation: string | null;
  suggestedWindow: string | null;
  monitoringNotes: string | null;
  aiProvider: string | null;
  aiModel: string | null;
  errorMessage: string | null;
  createdAt: ISODateString;
}

export interface QueryExecutionRecord {
  id: UUID;
  assessmentId: UUID;
  status: QueryExecutionStatus;
  sqlExecuted: string;
  scheduledAt: ISODateString | null;
  startedAt: ISODateString | null;
  completedAt: ISODateString | null;
  checkpointData: QueryExecutionCheckpoint | null;
  batchSize: number | null;
  attemptCount: number;
  maxExecutionDurationMs: number | null;
  windowEndsAt: ISODateString | null;
  nextEligibleAt: ISODateString | null;
  pausedAt: ISODateString | null;
  rescheduledAt: ISODateString | null;
  pausedReason: string | null;
  lastMetricsSnapshot: Record<string, unknown> | null;
  chunkingRequired: boolean;
  chunkPlan: Record<string, unknown> | null;
  lastCompletedCursor: string | null;
  chunksCompleted: number;
  totalExecutionSeconds: number;
  retryCount: number;
  lastPauseReason: string | null;
  durationMs: number | null;
  affectedRows: number | null;
  errorMessage: string | null;
  executionLog: Record<string, unknown> | null;
  triggeredBy: string;
  approvalNote: string | null;
  createdAt: ISODateString;
}

// Inputs to the analyze endpoint.
export interface AnalyzeQueryInput {
  targetDbId: UUID;
  mode: QueryAssessmentMode;
  input: string;
}

export interface ExecuteQueryInput {
  /** ISO date string. null = execute immediately. */
  scheduledAt?: string | null;
  /** Required when riskLevel >= MEDIUM — a free-text acknowledgement. */
  approvalNote?: string;
}

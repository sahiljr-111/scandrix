import type { ISODateString, UUID } from './common.types.js';

export type DriftSeverity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' | 'INFO';

export type DriftStatus = 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'FAILED';

/**
 * Stable machine codes for finding categories. The frontend filters and
 * groups by these; never change a value without a data migration.
 */
export type DriftCategory =
  // Whole-table
  | 'MISSING_TABLE'
  | 'EXTRA_TABLE'
  // Column structural
  | 'MISSING_COLUMN_IN_DB'
  | 'EXTRA_COLUMN_IN_DB'
  | 'TYPE_MISMATCH'
  | 'LENGTH_MISMATCH'
  | 'PRECISION_MISMATCH'
  | 'NULLABLE_MISMATCH'
  | 'DEFAULT_MISMATCH'
  | 'ENUM_VALUES_MISMATCH'
  // Column collation / encoding
  | 'CHARSET_MISMATCH'
  | 'COLLATION_MISMATCH'
  // Column-level uniqueness / primary key
  | 'UNIQUE_MISMATCH'
  | 'PRIMARY_KEY_MISMATCH'
  // Index
  | 'MISSING_INDEX'
  | 'EXTRA_INDEX_IN_DB'
  | 'INDEX_DEFINITION_MISMATCH';

export interface DriftFindingRecord {
  id: UUID;
  reportId: UUID;
  severity: DriftSeverity;
  category: DriftCategory;
  modelName: string | null;
  tableName: string | null;
  columnName: string | null;
  indexName: string | null;
  modelValue: unknown;
  dbValue: unknown;
  message: string;
  recommendation: string;
}

export type DriftSeverityCount = Record<DriftSeverity, number>;

export interface DriftReportRecord {
  id: UUID;
  scanId: UUID;
  snapshotId: UUID;
  status: DriftStatus;
  findingsTotal: number;
  bySeverity: DriftSeverityCount | null;
  errorMessage: string | null;
  startedAt: ISODateString | null;
  completedAt: ISODateString | null;
  createdAt: ISODateString;
}

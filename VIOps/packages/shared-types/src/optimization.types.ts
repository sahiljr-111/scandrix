import type { ISODateString, UUID } from './common.types.js';

export type OptimizationStatus = 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'FAILED';

export type OptimizationSeverity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' | 'INFO';

export type OptimizationArea = 'INDEX' | 'SCHEMA';

/**
 * Stable machine codes. The frontend filters and groups by these; never change
 * a value without a data migration.
 */
export type OptimizationCategory =
  // Index advisor
  | 'MISSING_INDEX'
  | 'DUPLICATE_INDEX'
  | 'UNUSED_INDEX'
  | 'OVER_INDEXING'
  | 'WRONG_COMPOSITE_ORDERING'
  // Schema optimizer
  | 'WRONG_DATATYPE'
  | 'OVERSIZED_DATATYPE'
  | 'NULLABLE_MISUSE'
  | 'BAD_DEFAULT';

export type OptimizationSeverityCount = Record<OptimizationSeverity, number>;
export type OptimizationAreaCount = Record<OptimizationArea, number>;

export interface OptimizationImpact {
  /** Qualitative impact rating. */
  impact: 'high' | 'medium' | 'low';
  /** Free-text explanation. */
  notes: string;
}

export interface OptimizationFindingRecord {
  id: UUID;
  reportId: UUID;
  severity: OptimizationSeverity;
  area: OptimizationArea;
  category: OptimizationCategory;
  tableName: string | null;
  columnName: string | null;
  indexName: string | null;
  columns: string[] | null;
  details: Record<string, unknown> | null;
  impactEstimate: OptimizationImpact | null;
  message: string;
  recommendation: string;
  /** Suggested DDL for the user to review. Never auto-executed. */
  suggestedSql: string | null;
}

export interface OptimizationReportRecord {
  id: UUID;
  scanId: UUID;
  snapshotId: UUID;
  status: OptimizationStatus;
  /** Composite health score (0–100, higher is better). */
  healthScore: number | null;
  indexingScore: number | null;
  optimizationScore: number | null;
  findingsTotal: number;
  bySeverity: OptimizationSeverityCount | null;
  byCategory: Partial<Record<OptimizationCategory, number>> | null;
  byArea: OptimizationAreaCount | null;
  queryCallSites: number;
  errorMessage: string | null;
  startedAt: ISODateString | null;
  completedAt: ISODateString | null;
  createdAt: ISODateString;
}

/** Output of the workspace query-column extractor — input to the index advisor. */
export interface QueryColumnReference {
  /** Path relative to repo root. */
  filePath: string;
  lineNumber: number;
  /** Best-effort table name (Sequelize model name lower-cased, or raw SQL FROM). */
  tableName: string | null;
  /** Columns referenced in WHERE. */
  whereColumns: string[];
  /** Columns referenced in JOIN ... ON. */
  joinColumns: string[];
  /** Columns in ORDER BY. */
  orderByColumns: string[];
  /** Columns in GROUP BY. */
  groupByColumns: string[];
  /** Source kind: which detector found this. */
  source: 'SEQUELIZE' | 'RAW_SQL';
}

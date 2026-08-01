import type { ISODateString, UUID } from './common.types.js';

export type QueryAnalysisStatus = 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'FAILED';

export type QueryFindingSeverity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' | 'INFO';

/**
 * Stable machine codes. The frontend filters and groups by these; never
 * change a value without a data migration.
 *
 * Categories are split by *what* is wrong, not by *where* (Sequelize vs raw).
 * The methodName + sqlText fields give the analyst the where-context.
 */
export type QueryFindingCategory =
  // Injection-shaped
  | 'SQL_INJECTION'
  | 'RAW_QUERY_DYNAMIC_INPUT'
  // Read-shape
  | 'SELECT_STAR'
  | 'MISSING_WHERE'
  | 'MISSING_LIMIT'
  | 'OFFSET_PAGINATION'
  | 'LIKE_LEADING_WILDCARD'
  // Write-shape (destructive without scope)
  | 'DESTRUCTIVE_MISSING_WHERE'
  // Code patterns
  | 'N_PLUS_ONE'
  | 'TRANSACTION_MISUSE'
  // Catch-all
  | 'PARSE_UNAVAILABLE';

export type QueryFindingSeverityCount = Record<QueryFindingSeverity, number>;

export interface QueryFindingRecord {
  id: UUID;
  analysisId: UUID;
  severity: QueryFindingSeverity;
  category: QueryFindingCategory;
  filePath: string;
  lineNumber: number;
  columnNumber: number | null;
  methodName: string | null;
  receiverName: string | null;
  snippet: string | null;
  sqlText: string | null;
  message: string;
  recommendation: string;
}

export interface QueryAnalysisRecord {
  id: UUID;
  scanId: UUID;
  status: QueryAnalysisStatus;
  findingsTotal: number;
  bySeverity: QueryFindingSeverityCount | null;
  byCategory: Partial<Record<QueryFindingCategory, number>> | null;
  filesAnalyzed: number;
  filesSkipped: number;
  errorMessage: string | null;
  startedAt: ISODateString | null;
  completedAt: ISODateString | null;
  createdAt: ISODateString;
}

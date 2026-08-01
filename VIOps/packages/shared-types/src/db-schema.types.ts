import type { ISODateString, UUID } from './common.types.js';
import type { NormalizedDataType } from './sequelize-model.types.js';

export type InspectionStatus =
  | 'QUEUED'
  | 'INSPECTING'
  | 'COMPLETED'
  | 'FAILED';

/**
 * One ordered key column of an index. Mirrors INFORMATION_SCHEMA.STATISTICS.
 */
export interface InspectedIndexColumn {
  columnName: string;
  seqInIndex: number;
  /** For prefix indexes (e.g. INDEX (col(20))). Null when full-column. */
  subPart: number | null;
  /** 'A' (ascending), 'D' (descending), or null for HASH/FULLTEXT. */
  collation: 'A' | 'D' | null;
}

export interface InspectedIndex {
  indexName: string;
  isUnique: boolean;
  isPrimary: boolean;
  indexType: string | null;
  columns: InspectedIndexColumn[];
}

export interface InspectedColumn {
  columnName: string;
  ordinalPosition: number;
  /** "varchar", "int", "json", "datetime", etc. */
  dataType: string;
  /** "varchar(100)", "int(11) unsigned", "enum('a','b')" */
  columnType: string;
  /** Same shape as the Sequelize parser's NormalizedDataType for structural compare. */
  normalizedType: NormalizedDataType;
  isNullable: boolean;
  columnDefault: string | null;
  charset: string | null;
  collation: string | null;
  isPrimaryKey: boolean;
  /** True only for single-column unique indexes. Multi-column unique is on indexes. */
  isUnique: boolean;
  /** INFORMATION_SCHEMA.COLUMNS.EXTRA — e.g. "auto_increment". */
  extra: string | null;
  comment: string | null;
}

export interface InspectedTable {
  schemaName: string;
  tableName: string;
  engine: string | null;
  charset: string | null;
  collation: string | null;
  /** TABLE_ROWS — InnoDB estimate, treat as advisory. */
  rowCount: number | null;
  dataSizeBytes: number | null;
  comment: string | null;
  columns: InspectedColumn[];
  indexes: InspectedIndex[];
}

export interface InspectionResult {
  databaseName: string;
  serverVersion: string;
  defaultCharset: string;
  defaultCollation: string;
  tables: InspectedTable[];
  startedAt: ISODateString;
  completedAt: ISODateString;
}

// ---- API-facing snapshot records ----

export interface DbSchemaSnapshotRecord {
  id: UUID;
  targetDbId: UUID;
  scanId: UUID | null;
  status: InspectionStatus;
  errorMessage: string | null;
  serverVersion: string | null;
  defaultCharset: string | null;
  defaultCollation: string | null;
  tableCount: number;
  columnCount: number;
  startedAt: ISODateString | null;
  completedAt: ISODateString | null;
  createdAt: ISODateString;
}

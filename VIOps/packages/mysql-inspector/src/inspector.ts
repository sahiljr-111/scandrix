import mysql, { type Connection, type RowDataPacket } from 'mysql2/promise';
import type {
  InspectedColumn,
  InspectedIndex,
  InspectedIndexColumn,
  InspectedTable,
  InspectionResult,
} from '@scandrix/shared-types';
import { normalizeMysqlColumnType } from './type-normalizer.js';

export interface InspectorConnection {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  /** Connection + query timeout in ms. Default 15000. */
  connectTimeout?: number;
  /** Whether to enable SSL. Defaults to true for RDS-like hosts, false otherwise. */
  ssl?: boolean;
  /**
   * Optional whitelist of table names to inspect. When non-empty, narrows
   * every INFORMATION_SCHEMA read to these tables only — case-insensitive.
   * Used to scope a scan to code-referenced tables and to refresh a single
   * table after a Scandrix-executed DDL. Empty/undefined = inspect all.
   */
  tableFilter?: string[];
}

/**
 * Cheap connectivity check used by the API's "test connection" endpoint and
 * by the inspector before doing the heavy lifting. Returns version string on
 * success, throws on failure.
 */
export async function testConnection(conn: InspectorConnection): Promise<string> {
  const client = await connect(conn);
  try {
    const [rows] = await client.query<RowDataPacket[]>('SELECT VERSION() AS version');
    const first = rows[0];
    return (first?.version as string) ?? 'unknown';
  } finally {
    await client.end();
  }
}

/**
 * Reads INFORMATION_SCHEMA for the configured database and returns a fully
 * normalized snapshot. Every query is read-only.
 *
 * Performance note: we issue four bulk queries (tables, columns, statistics,
 * key_column_usage) rather than per-table round trips. For a 200-table schema
 * this is ~4 queries total instead of 800.
 */
export async function inspectDatabase(conn: InspectorConnection): Promise<InspectionResult> {
  const startedAt = new Date();
  const client = await connect(conn);
  // Lower-cased filter for case-insensitive matching against INFORMATION_SCHEMA.
  // MySQL's `lower_case_table_names` varies by platform; comparing on the
  // lowercase form is the only portable way to filter reliably.
  const filter =
    conn.tableFilter && conn.tableFilter.length > 0
      ? Array.from(new Set(conn.tableFilter.map((t) => t.toLowerCase())))
      : null;
  try {
    const [serverVersion, schemaInfo] = await Promise.all([
      readServerVersion(client),
      readSchemaInfo(client, conn.database),
    ]);

    const [tableRows, columnRows, statisticsRows] = await Promise.all([
      readTables(client, conn.database, filter),
      readColumns(client, conn.database, filter),
      readStatistics(client, conn.database, filter),
    ]);

    const tables = assembleTables(tableRows, columnRows, statisticsRows);
    const completedAt = new Date();

    return {
      databaseName: conn.database,
      serverVersion,
      defaultCharset: schemaInfo.charset,
      defaultCollation: schemaInfo.collation,
      tables,
      startedAt: startedAt.toISOString() as InspectionResult['startedAt'],
      completedAt: completedAt.toISOString() as InspectionResult['completedAt'],
    };
  } finally {
    await client.end();
  }
}

async function connect(conn: InspectorConnection): Promise<Connection> {
  const useSsl = conn.ssl ?? /\.(rds\.amazonaws\.com|amazonaws\.com)$/i.test(conn.host);
  const client = await mysql.createConnection({
    host: conn.host,
    port: conn.port,
    user: conn.user,
    password: conn.password,
    database: conn.database,
    connectTimeout: conn.connectTimeout ?? 15_000,
    // Safety: defense in depth. The inspector itself only issues SELECTs,
    // but session-level READ ONLY blocks accidental writes even via SP/views.
    // (Only takes effect on MySQL 5.7+ which is universal at this point.)
    multipleStatements: false,
    ...(useSsl
      ? { ssl: { rejectUnauthorized: false } }
      : {}),
  });
  // Belt-and-braces: explicitly mark this session read-only.
  await client.query('SET SESSION TRANSACTION READ ONLY').catch(() => undefined);
  return client;
}

async function readServerVersion(client: Connection): Promise<string> {
  const [rows] = await client.query<RowDataPacket[]>('SELECT VERSION() AS version');
  return (rows[0]?.version as string) ?? 'unknown';
}

async function readSchemaInfo(
  client: Connection,
  database: string,
): Promise<{ charset: string; collation: string }> {
  const [rows] = await client.query<RowDataPacket[]>(
    `SELECT DEFAULT_CHARACTER_SET_NAME AS charset, DEFAULT_COLLATION_NAME AS collation
       FROM INFORMATION_SCHEMA.SCHEMATA
      WHERE SCHEMA_NAME = ?`,
    [database],
  );
  const row = rows[0];
  return {
    charset: (row?.charset as string) ?? '',
    collation: (row?.collation as string) ?? '',
  };
}

interface RawTableRow extends RowDataPacket {
  TABLE_SCHEMA: string;
  TABLE_NAME: string;
  ENGINE: string | null;
  TABLE_COLLATION: string | null;
  TABLE_ROWS: number | null;
  DATA_LENGTH: number | null;
  TABLE_COMMENT: string | null;
}

async function readTables(
  client: Connection,
  database: string,
  filter: string[] | null,
): Promise<RawTableRow[]> {
  const params: unknown[] = [database];
  let filterClause = '';
  if (filter && filter.length > 0) {
    const placeholders = filter.map(() => '?').join(', ');
    filterClause = ` AND LOWER(TABLE_NAME) IN (${placeholders})`;
    params.push(...filter);
  }
  const [rows] = await client.query<RawTableRow[]>(
    `SELECT TABLE_SCHEMA, TABLE_NAME, ENGINE, TABLE_COLLATION, TABLE_ROWS,
            DATA_LENGTH, TABLE_COMMENT
       FROM INFORMATION_SCHEMA.TABLES
      WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'BASE TABLE'${filterClause}
      ORDER BY TABLE_NAME`,
    params,
  );
  return rows;
}

interface RawColumnRow extends RowDataPacket {
  TABLE_SCHEMA: string;
  TABLE_NAME: string;
  COLUMN_NAME: string;
  ORDINAL_POSITION: number;
  DATA_TYPE: string;
  COLUMN_TYPE: string;
  IS_NULLABLE: 'YES' | 'NO';
  COLUMN_DEFAULT: string | null;
  CHARACTER_SET_NAME: string | null;
  COLLATION_NAME: string | null;
  COLUMN_KEY: 'PRI' | 'UNI' | 'MUL' | '';
  EXTRA: string | null;
  COLUMN_COMMENT: string | null;
}

async function readColumns(
  client: Connection,
  database: string,
  filter: string[] | null,
): Promise<RawColumnRow[]> {
  const params: unknown[] = [database];
  let filterClause = '';
  if (filter && filter.length > 0) {
    const placeholders = filter.map(() => '?').join(', ');
    filterClause = ` AND LOWER(TABLE_NAME) IN (${placeholders})`;
    params.push(...filter);
  }
  const [rows] = await client.query<RawColumnRow[]>(
    `SELECT TABLE_SCHEMA, TABLE_NAME, COLUMN_NAME, ORDINAL_POSITION,
            DATA_TYPE, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT,
            CHARACTER_SET_NAME, COLLATION_NAME, COLUMN_KEY, EXTRA, COLUMN_COMMENT
       FROM INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_SCHEMA = ?${filterClause}
      ORDER BY TABLE_NAME, ORDINAL_POSITION`,
    params,
  );
  return rows;
}

interface RawStatisticsRow extends RowDataPacket {
  TABLE_SCHEMA: string;
  TABLE_NAME: string;
  INDEX_NAME: string;
  NON_UNIQUE: number;
  SEQ_IN_INDEX: number;
  COLUMN_NAME: string;
  COLLATION: 'A' | 'D' | null;
  SUB_PART: number | null;
  INDEX_TYPE: string | null;
}

async function readStatistics(
  client: Connection,
  database: string,
  filter: string[] | null,
): Promise<RawStatisticsRow[]> {
  const params: unknown[] = [database];
  let filterClause = '';
  if (filter && filter.length > 0) {
    const placeholders = filter.map(() => '?').join(', ');
    filterClause = ` AND LOWER(TABLE_NAME) IN (${placeholders})`;
    params.push(...filter);
  }
  const [rows] = await client.query<RawStatisticsRow[]>(
    `SELECT TABLE_SCHEMA, TABLE_NAME, INDEX_NAME, NON_UNIQUE, SEQ_IN_INDEX,
            COLUMN_NAME, COLLATION, SUB_PART, INDEX_TYPE
       FROM INFORMATION_SCHEMA.STATISTICS
      WHERE TABLE_SCHEMA = ?${filterClause}
      ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX`,
    params,
  );
  return rows;
}

function assembleTables(
  tableRows: RawTableRow[],
  columnRows: RawColumnRow[],
  statisticsRows: RawStatisticsRow[],
): InspectedTable[] {
  // Index columns and indexes by table name for O(1) attach.
  const columnsByTable = new Map<string, InspectedColumn[]>();
  for (const c of columnRows) {
    const list = columnsByTable.get(c.TABLE_NAME) ?? [];
    list.push({
      columnName: c.COLUMN_NAME,
      ordinalPosition: c.ORDINAL_POSITION,
      dataType: c.DATA_TYPE,
      columnType: c.COLUMN_TYPE,
      normalizedType: normalizeMysqlColumnType(c.COLUMN_TYPE),
      isNullable: c.IS_NULLABLE === 'YES',
      columnDefault: c.COLUMN_DEFAULT,
      charset: c.CHARACTER_SET_NAME,
      collation: c.COLLATION_NAME,
      isPrimaryKey: c.COLUMN_KEY === 'PRI',
      isUnique: c.COLUMN_KEY === 'UNI',
      extra: c.EXTRA && c.EXTRA.length > 0 ? c.EXTRA : null,
      comment: c.COLUMN_COMMENT && c.COLUMN_COMMENT.length > 0 ? c.COLUMN_COMMENT : null,
    });
    columnsByTable.set(c.TABLE_NAME, list);
  }

  // Group STATISTICS rows by (table, index_name).
  type IndexAcc = {
    isUnique: boolean;
    isPrimary: boolean;
    indexType: string | null;
    columns: InspectedIndexColumn[];
  };
  const indexesByTable = new Map<string, Map<string, IndexAcc>>();
  for (const s of statisticsRows) {
    let tableMap = indexesByTable.get(s.TABLE_NAME);
    if (!tableMap) {
      tableMap = new Map();
      indexesByTable.set(s.TABLE_NAME, tableMap);
    }
    let acc = tableMap.get(s.INDEX_NAME);
    if (!acc) {
      acc = {
        isUnique: s.NON_UNIQUE === 0,
        isPrimary: s.INDEX_NAME === 'PRIMARY',
        indexType: s.INDEX_TYPE,
        columns: [],
      };
      tableMap.set(s.INDEX_NAME, acc);
    }
    acc.columns.push({
      columnName: s.COLUMN_NAME,
      seqInIndex: s.SEQ_IN_INDEX,
      subPart: s.SUB_PART,
      collation: s.COLLATION,
    });
  }

  return tableRows.map((t) => {
    const tableMap = indexesByTable.get(t.TABLE_NAME);
    const indexes: InspectedIndex[] = tableMap
      ? Array.from(tableMap.entries()).map(([indexName, acc]) => ({
          indexName,
          isUnique: acc.isUnique,
          isPrimary: acc.isPrimary,
          indexType: acc.indexType,
          // Already inserted in SEQ_IN_INDEX order, but defensively sort.
          columns: acc.columns.sort((a, b) => a.seqInIndex - b.seqInIndex),
        }))
      : [];

    // TABLE_COLLATION is like "utf8mb4_unicode_ci". The charset part is
    // everything before the first underscore.
    const collation = t.TABLE_COLLATION ?? null;
    const charset = collation ? collation.split('_')[0] ?? null : null;

    return {
      schemaName: t.TABLE_SCHEMA,
      tableName: t.TABLE_NAME,
      engine: t.ENGINE,
      charset,
      collation,
      rowCount: t.TABLE_ROWS,
      dataSizeBytes: t.DATA_LENGTH,
      comment: t.TABLE_COMMENT && t.TABLE_COMMENT.length > 0 ? t.TABLE_COMMENT : null,
      columns: columnsByTable.get(t.TABLE_NAME) ?? [],
      indexes,
    };
  });
}

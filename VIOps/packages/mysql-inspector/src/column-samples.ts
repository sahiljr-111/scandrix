import mysql, { type Connection, type RowDataPacket } from 'mysql2/promise';
import type { InspectorConnection } from './inspector.js';

export interface FetchColumnSamplesOptions {
  tableName: string;
  columnName: string;
  /** Prefer ordering by this column (typically PK) for recent rows. */
  orderByColumn?: string | null;
  /** How many sample values to return for display. Capped at 20. Default 15. */
  limit?: number;
  /**
   * Max meaningful (non-null, non-empty) rows to read from DB. Default 2000.
   * SQL filters null/empty before the limit — so this is 2000 real values, not
   * 2000 table rows that might mostly be null.
   */
  scanWindow?: number;
}

export interface ColumnSampleResult {
  /** Up to `limit` sample values for display / AI context. */
  values: string[];
  /** Every meaningful value read (capped by scanWindow) — used for max-length stats. */
  allValues: string[];
  distinctCount: number;
  orderByUsed: string | null;
  maxSampleLength: number;
  minSampleLength: number;
  meaningfulRowCount: number;
}

/**
 * Reads meaningful values from a drifted column on the specific table.
 *
 * Flow matches the product expectation:
 *   1. Target the drift table + column
 *   2. SQL-filter to NOT NULL and non-empty (trimmed)
 *   3. Newest-first when an order column is known
 *   4. Return actual stored values for type/length recommendation
 */
export async function fetchColumnSamples(
  conn: InspectorConnection,
  opts: FetchColumnSamplesOptions,
): Promise<ColumnSampleResult> {
  const displayCount = Math.min(Math.max(opts.limit ?? 15, 1), 20);
  const scanWindow = Math.min(Math.max(opts.scanWindow ?? 2000, displayCount), 5000);
  const client = await connectForSamples(conn);
  try {
    const tableId = mysql.escapeId(opts.tableName);
    const colId = mysql.escapeId(opts.columnName);
    const orderBy =
      opts.orderByColumn && opts.orderByColumn.length > 0
        ? mysql.escapeId(opts.orderByColumn)
        : null;

    // Filter null + empty at the DB — only meaningful rows enter the result set.
    const nonEmptyPredicate = `${colId} IS NOT NULL AND LENGTH(TRIM(CAST(${colId} AS CHAR))) > 0`;
    const sql = orderBy
      ? `SELECT ${colId} AS v FROM ${tableId} WHERE ${nonEmptyPredicate} ORDER BY ${orderBy} DESC LIMIT ${scanWindow}`
      : `SELECT ${colId} AS v FROM ${tableId} WHERE ${nonEmptyPredicate} LIMIT ${scanWindow}`;

    const [rows] = await client.query<RowDataPacket[]>(sql);
    const allValues = rows.map((r) => stringifySampleValue(r.v));
    const values = allValues.slice(0, displayCount);
    const lengths = allValues.map((v) => v.length);
    const maxSampleLength = lengths.length > 0 ? Math.max(...lengths) : 0;
    const minSampleLength = lengths.length > 0 ? Math.min(...lengths) : 0;

    return {
      values,
      allValues,
      distinctCount: new Set(allValues).size,
      orderByUsed: orderBy ? opts.orderByColumn ?? null : null,
      maxSampleLength,
      minSampleLength,
      meaningfulRowCount: allValues.length,
    };
  } finally {
    await client.end();
  }
}

function stringifySampleValue(v: unknown): string {
  if (v === null || v === undefined) return 'NULL';
  if (v instanceof Date) return v.toISOString();
  if (Buffer.isBuffer(v)) return v.toString('utf8');
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

async function connectForSamples(conn: InspectorConnection): Promise<Connection> {
  const useSsl = conn.ssl ?? /\.(rds\.amazonaws\.com|amazonaws\.com)$/i.test(conn.host);
  const client = await mysql.createConnection({
    host: conn.host,
    port: conn.port,
    user: conn.user,
    password: conn.password,
    database: conn.database,
    connectTimeout: conn.connectTimeout ?? 8_000,
    multipleStatements: false,
    ...(useSsl ? { ssl: { rejectUnauthorized: false } } : {}),
  });
  await client.query('SET SESSION TRANSACTION READ ONLY').catch(() => undefined);
  return client;
}

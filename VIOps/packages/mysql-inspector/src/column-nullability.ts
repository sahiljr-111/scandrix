import mysql, { type Connection, type RowDataPacket } from 'mysql2/promise';
import type { InspectorConnection } from './inspector.js';

export interface FetchColumnNullabilityOptions {
  tableName: string;
  columnName: string;
}

export interface ColumnNullabilityResult {
  hasNullValues: boolean;
  nullCount: number;
  totalRows: number;
}

/**
 * Counts NULL vs total rows for a column on the drift table. Used for
 * NULLABLE_MISMATCH insights — answers "does production data actually use NULL?"
 */
export async function fetchColumnNullability(
  conn: InspectorConnection,
  opts: FetchColumnNullabilityOptions,
): Promise<ColumnNullabilityResult> {
  const client = await connectForNullability(conn);
  try {
    const tableId = mysql.escapeId(opts.tableName);
    const colId = mysql.escapeId(opts.columnName);
    const [rows] = await client.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS total_rows, SUM(CASE WHEN ${colId} IS NULL THEN 1 ELSE 0 END) AS null_count FROM ${tableId}`,
    );
    const row = rows[0];
    const totalRows = Number(row?.total_rows ?? 0);
    const nullCount = Number(row?.null_count ?? 0);
    return {
      hasNullValues: nullCount > 0,
      nullCount,
      totalRows,
    };
  } finally {
    await client.end();
  }
}

async function connectForNullability(conn: InspectorConnection): Promise<Connection> {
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

import { Parser } from 'node-sql-parser';
import type {
  InspectedTable,
  QueryChunkPlan,
  QueryRiskLevel,
} from '@scandrix/shared-types';
import { QUERY_SCHEDULER_POLICY } from '@scandrix/shared-types';

const sqlParser = new Parser();
const PK_LIST_TOKEN = '__SCANDRIX_PK_LIST__';

export interface PlanChunkedExecutionInput {
  sql: string;
  tables: InspectedTable[];
  riskLevel: QueryRiskLevel;
  chunkSize?: number | null;
}

export type PlanChunkedExecutionResult =
  | { chunkable: true; plan: QueryChunkPlan }
  | { chunkable: false; reason: string };

export function planChunkedExecution(
  input: PlanChunkedExecutionInput,
): PlanChunkedExecutionResult {
  if (!QUERY_SCHEDULER_POLICY.chunkedRiskLevels.includes(input.riskLevel)) {
    return { chunkable: false, reason: `Risk level ${input.riskLevel} does not require chunking.` };
  }

  const chunkSize = normalizeChunkSize(input.chunkSize);
  let ast: unknown;
  try {
    ast = sqlParser.astify(input.sql, { database: 'MySQL' });
  } catch (err) {
    return {
      chunkable: false,
      reason: `SQL must parse cleanly before chunk planning: ${
        err instanceof Error ? err.message : 'parse failed'
      }`,
    };
  }

  if (Array.isArray(ast)) {
    if (ast.length !== 1) {
      return { chunkable: false, reason: 'Multi-statement SQL cannot be chunked safely.' };
    }
    ast = ast[0];
  }
  if (!isRecord(ast)) return { chunkable: false, reason: 'SQL parser returned an unknown AST.' };

  const type = typeof ast.type === 'string' ? ast.type.toLowerCase() : null;
  if (type !== 'select' && type !== 'update' && type !== 'delete') {
    return {
      chunkable: false,
      reason: 'Only single-table SELECT, UPDATE, and DELETE statements can be chunked.',
    };
  }

  const tableRef = getSingleTableRef(ast, type);
  if (!tableRef) {
    return {
      chunkable: false,
      reason: 'Chunking requires exactly one target table and no joins.',
    };
  }
  if (!ast.where) {
    return { chunkable: false, reason: 'Chunked execution requires an explicit WHERE clause.' };
  }
  if (ast.orderby || ast.limit) {
    return {
      chunkable: false,
      reason: 'Queries with existing ORDER BY or LIMIT are not chunkable by the scheduler.',
    };
  }

  const table = input.tables.find(
    (t) => t.tableName.toLowerCase() === tableRef.tableName.toLowerCase(),
  );
  if (!table) {
    return { chunkable: false, reason: `Table '${tableRef.tableName}' was not found in schema.` };
  }
  const primaryKeys = table.columns.filter((c) => c.isPrimaryKey);
  if (primaryKeys.length !== 1 || !primaryKeys[0]) {
    return {
      chunkable: false,
      reason: `Table '${table.tableName}' must have a single-column primary key for cursor checkpointing.`,
    };
  }
  const primaryKeyColumn = primaryKeys[0].columnName;
  const cursorRef = `${quoteIdent(tableRef.alias ?? table.tableName)}.${quoteIdent(primaryKeyColumn)}`;
  const fromSql = `${quoteIdent(table.tableName)}${
    tableRef.alias ? ` AS ${quoteIdent(tableRef.alias)}` : ''
  }`;
  const whereSql = extractWhereSql(ast.where);
  if (!whereSql) {
    return { chunkable: false, reason: 'Could not render the WHERE clause for chunking.' };
  }

  let applySqlTemplate: string | null = null;
  if (type === 'update') {
    const renderedSet = renderUpdateSet(ast, primaryKeyColumn);
    if (!renderedSet.ok) return { chunkable: false, reason: renderedSet.reason };
    applySqlTemplate = `UPDATE ${quoteIdent(table.tableName)} SET ${renderedSet.sql} WHERE ${quoteIdent(
      primaryKeyColumn,
    )} IN (${PK_LIST_TOKEN})`;
  } else if (type === 'delete') {
    applySqlTemplate = `DELETE FROM ${quoteIdent(table.tableName)} WHERE ${quoteIdent(
      primaryKeyColumn,
    )} IN (${PK_LIST_TOKEN})`;
  }

  const cursorPredicate = `(? IS NULL OR ${cursorRef} > ?)`;
  const selectIdsSql =
    `SELECT ${cursorRef} AS ${quoteIdent('__scandrix_pk')} FROM ${fromSql} ` +
    `WHERE ${cursorPredicate} AND (${whereSql}) ` +
    `ORDER BY ${cursorRef} ASC LIMIT ? FOR UPDATE SKIP LOCKED`;
  const selectRowsSql =
    type === 'select'
      ? `SELECT * FROM ${fromSql} WHERE ${cursorPredicate} AND (${whereSql}) ORDER BY ${cursorRef} ASC LIMIT ?`
      : null;

  return {
    chunkable: true,
    plan: {
      kind: 'primary-key-cursor',
      operation: type.toUpperCase() as QueryChunkPlan['operation'],
      tableName: table.tableName,
      tableAlias: tableRef.alias,
      primaryKeyColumn,
      chunkSize,
      estimatedTotalRows: table.rowCount,
      selectIdsSql,
      selectRowsSql,
      applySqlTemplate,
      pkListToken: PK_LIST_TOKEN,
    },
  };
}

function normalizeChunkSize(raw: number | null | undefined): number {
  const value = raw ?? QUERY_SCHEDULER_POLICY.defaultChunkSize;
  if (!Number.isInteger(value)) {
    throw new Error('chunkSize must be an integer.');
  }
  if (
    value < QUERY_SCHEDULER_POLICY.minChunkSize ||
    value > QUERY_SCHEDULER_POLICY.maxChunkSize
  ) {
    throw new Error(
      `chunkSize must be between ${QUERY_SCHEDULER_POLICY.minChunkSize} and ${QUERY_SCHEDULER_POLICY.maxChunkSize}.`,
    );
  }
  return value;
}

function getSingleTableRef(
  ast: Record<string, unknown>,
  type: string,
): { tableName: string; alias: string | null } | null {
  const refs = type === 'update' ? ast.table : ast.from;
  if (!Array.isArray(refs) || refs.length !== 1) return null;
  const ref = refs[0];
  if (!isRecord(ref)) return null;
  if (ref.join) return null;
  const tableName = typeof ref.table === 'string' ? ref.table : null;
  if (!tableName) return null;
  return {
    tableName,
    alias: typeof ref.as === 'string' ? ref.as : null,
  };
}

function extractWhereSql(where: unknown): string | null {
  try {
    const fakeSelect = {
      type: 'select',
      columns: [{ expr: { type: 'number', value: 1 }, as: null }],
      from: [{ db: null, table: '__scandrix__', as: null }],
      where,
    };
    const sql = sqlParser.sqlify(fakeSelect as never, { database: 'MySQL' });
    const marker = ' WHERE ';
    const idx = sql.indexOf(marker);
    return idx === -1 ? null : sql.slice(idx + marker.length);
  } catch {
    return null;
  }
}

function renderUpdateSet(
  ast: Record<string, unknown>,
  primaryKeyColumn: string,
): { ok: true; sql: string } | { ok: false; reason: string } {
  const entries = ast.set;
  if (!Array.isArray(entries) || entries.length === 0) {
    return { ok: false, reason: 'UPDATE statements must have at least one SET assignment.' };
  }
  const rendered: string[] = [];
  for (const entry of entries) {
    if (!isRecord(entry)) return { ok: false, reason: 'Unsupported UPDATE assignment shape.' };
    const column = typeof entry.column === 'string' ? entry.column : null;
    if (!column) return { ok: false, reason: 'UPDATE assignment is missing a column name.' };
    if (column.toLowerCase() === primaryKeyColumn.toLowerCase()) {
      return { ok: false, reason: 'Chunked UPDATE cannot modify the primary key cursor column.' };
    }
    const value = renderIdempotentLiteral(entry.value);
    if (!value.ok) return value;
    rendered.push(`${quoteIdent(column)} = ${value.sql}`);
  }
  return { ok: true, sql: rendered.join(', ') };
}

function renderIdempotentLiteral(
  value: unknown,
): { ok: true; sql: string } | { ok: false; reason: string } {
  if (!isRecord(value)) {
    return { ok: false, reason: 'UPDATE values must be literal constants for safe retry.' };
  }
  switch (value.type) {
    case 'number':
      return { ok: true, sql: String(value.value) };
    case 'single_quote_string':
    case 'double_quote_string':
      return { ok: true, sql: quoteString(String(value.value ?? '')) };
    case 'bool':
      return { ok: true, sql: value.value ? 'TRUE' : 'FALSE' };
    case 'null':
      return { ok: true, sql: 'NULL' };
    default:
      return {
        ok: false,
        reason:
          'Chunked UPDATE values must be idempotent literals; expressions/functions like NOW() or col + 1 are blocked.',
      };
  }
}

function quoteIdent(value: string): string {
  return `\`${value.replace(/`/g, '``')}\``;
}

function quoteString(value: string): string {
  return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "''")}'`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

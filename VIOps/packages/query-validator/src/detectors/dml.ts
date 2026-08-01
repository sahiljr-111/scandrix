import type { InspectedTable } from '@scandrix/shared-types';
import type { ValidatedIssue, QuerySchemaContext } from '../validator.js';

/**
 * DML detectors: UPDATE / DELETE / SELECT / INSERT. Cross-references the
 * snapshot to catch missing WHERE, full-table scan risk, missing indexes,
 * operations on large tables, and Cartesian joins.
 */
export function detectDmlIssues(
  type: string,
  stmt: Record<string, unknown>,
  schema: QuerySchemaContext,
): ValidatedIssue[] {
  const issues: ValidatedIssue[] = [];

  const tableName = readDmlTable(type, stmt);
  const table = tableName ? findTable(schema, tableName) : null;

  // 1. Table must exist (selects against UNION/subquery skip).
  if (tableName && !table && (type === 'update' || type === 'delete')) {
    issues.push({
      severity: 'CRITICAL',
      category: 'UNKNOWN_TABLE',
      tableName,
      columnName: null,
      message: `Table '${tableName}' does not exist in '${schema.databaseName}'.`,
      recommendation: 'Check the table name. Re-run the inspector if the schema changed recently.',
      details: null,
    });
    return issues;
  }

  const where = stmt.where;
  const whereColumns = collectColumnRefs(where);

  // 2. Destructive without WHERE.
  if ((type === 'update' || type === 'delete') && !where) {
    issues.push({
      severity: 'CRITICAL',
      category: 'MISSING_WHERE',
      tableName,
      columnName: null,
      message: `${type.toUpperCase()} without a WHERE clause — affects every row on '${tableName ?? 'unknown'}'.`,
      recommendation:
        type === 'delete'
          ? 'If a full-table wipe is truly intentional, use TRUNCATE TABLE explicitly, after a backup. Otherwise add a WHERE.'
          : 'Add a WHERE clause that scopes the rows to update.',
      details: null,
    });
  }

  // 3. Missing-index check on WHERE columns.
  if (table && whereColumns.length > 0) {
    const indexed = new Set(
      table.indexes.flatMap((i) => i.columns.map((c) => c.columnName.toLowerCase())),
    );
    for (const col of whereColumns) {
      if (!indexed.has(col.toLowerCase())) {
        issues.push({
          severity: (table.rowCount ?? 0) > 100_000 ? 'HIGH' : 'MEDIUM',
          category: 'NO_INDEX_ON_WHERE_COLUMN',
          tableName: table.tableName,
          columnName: col,
          message: `WHERE filters on '${col}' but '${table.tableName}' has no index covering it. ${table.rowCount ? `Table has ~${formatRows(table.rowCount)} rows.` : ''}`,
          recommendation:
            `Add an index on (${col}) BEFORE running this in production — without it, the DB will full-scan. ` +
            `On a large table, use gh-ost / pt-online-schema-change to add the index.`,
          details: { rowCount: table.rowCount },
        });
      }
    }
  }

  // 4. Large-table operation flag (any DML on > threshold rows).
  if (
    table &&
    (type === 'update' || type === 'delete') &&
    table.rowCount &&
    table.rowCount > (schema.largeTableThreshold ?? 1_000_000)
  ) {
    issues.push({
      severity: 'HIGH',
      category: 'OPERATION_ON_LARGE_TABLE',
      tableName: table.tableName,
      columnName: null,
      message: `${type.toUpperCase()} on '${table.tableName}' (~${formatRows(table.rowCount)} rows). Risk of long lock + replication lag.`,
      recommendation:
        `Batch the operation. Example pattern: ${type === 'delete' ? 'DELETE' : 'UPDATE'} ... WHERE id BETWEEN :start AND :start + 5000 in a loop with a brief sleep. ` +
        `Consider scheduling for off-peak.`,
      details: { rowCount: table.rowCount },
    });
  }

  // 5. SELECT without WHERE on a large table — full-scan risk.
  if (type === 'select' && !where && table && (table.rowCount ?? 0) > 10_000) {
    issues.push({
      severity: 'MEDIUM',
      category: 'FULL_TABLE_SCAN',
      tableName: table.tableName,
      columnName: null,
      message: `SELECT without WHERE on '${table.tableName}' (~${formatRows(table.rowCount ?? 0)} rows).`,
      recommendation:
        'Add a WHERE or LIMIT. For read-heavy reporting on large tables, consider a read replica or cursor pagination.',
      details: { rowCount: table.rowCount },
    });
  }

  // 6. Empty WHERE object (where: {}).
  if (where && typeof where === 'object' && Object.keys(where as object).length === 0) {
    issues.push({
      severity: 'CRITICAL',
      category: 'EMPTY_WHERE',
      tableName,
      columnName: null,
      message: `WHERE clause is present but empty — matches every row.`,
      recommendation: 'Add predicates inside the WHERE clause.',
      details: null,
    });
  }

  // 7. Cartesian join heuristic.
  if (Array.isArray(stmt.from) && stmt.from.length > 1) {
    let hasJoinCondition = false;
    for (const f of stmt.from) {
      if (f && typeof f === 'object' && (f as Record<string, unknown>).on) {
        hasJoinCondition = true;
        break;
      }
    }
    if (!hasJoinCondition && type === 'select') {
      issues.push({
        severity: 'HIGH',
        category: 'CARTESIAN_JOIN',
        tableName: null,
        columnName: null,
        message: 'Multi-table SELECT without an ON clause — Cartesian product.',
        recommendation: 'Add an explicit JOIN ... ON or correlate via WHERE. A Cartesian product on two non-trivial tables can fill memory.',
        details: { tablesInvolved: stmt.from.length },
      });
    }
  }

  return issues;
}

// ---- helpers --------------------------------------------------------------

function readDmlTable(type: string, stmt: Record<string, unknown>): string | null {
  // SELECT/DELETE → from = [{ table, ... }]
  // UPDATE → table = [{ table, ... }]
  // INSERT → table = [{ table, ... }]
  const sources = type === 'select' || type === 'delete' ? stmt.from : stmt.table;
  if (Array.isArray(sources) && sources.length > 0) {
    const s0 = sources[0];
    if (s0 && typeof s0 === 'object' && typeof (s0 as Record<string, unknown>).table === 'string') {
      return (s0 as Record<string, unknown>).table as string;
    }
  }
  return null;
}

function findTable(schema: QuerySchemaContext, name: string): InspectedTable | null {
  const lower = name.toLowerCase();
  return schema.tables.find((t) => t.tableName.toLowerCase() === lower) ?? null;
}

function collectColumnRefs(where: unknown): string[] {
  const out = new Set<string>();
  walk(where);
  return [...out];

  function walk(n: unknown): void {
    if (!n || typeof n !== 'object') return;
    const obj = n as Record<string, unknown>;
    if (obj.type === 'column_ref' && typeof obj.column === 'string') out.add(obj.column);
    if (obj.left) walk(obj.left);
    if (obj.right) walk(obj.right);
    if (Array.isArray(obj.value)) for (const v of obj.value) walk(v);
  }
}

function formatRows(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

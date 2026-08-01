import type { InspectedColumn, InspectedTable } from '@scandrix/shared-types';
import type { ValidatedIssue, QuerySchemaContext } from '../validator.js';

/**
 * DDL detectors: ALTER / CREATE / DROP. Cross-references the snapshot to
 * catch "column already exists", "table not found", oversized datatypes, etc.
 */
export function detectDdlIssues(
  type: string,
  stmt: Record<string, unknown>,
  schema: QuerySchemaContext,
): ValidatedIssue[] {
  const issues: ValidatedIssue[] = [];
  const tableName = readTargetTable(stmt);
  if (!tableName) return issues;

  const table = findTable(schema, tableName);
  if (!table && type !== 'create') {
    issues.push({
      severity: 'CRITICAL',
      category: 'TABLE_NOT_FOUND',
      tableName,
      columnName: null,
      message: `Table '${tableName}' does not exist in '${schema.databaseName}'.`,
      recommendation:
        'Verify the table name. If it was renamed/dropped recently, re-run the inspector to refresh the snapshot.',
      details: { availableTables: schema.tables.slice(0, 20).map((t) => t.tableName) },
    });
    return issues;
  }

  if (type === 'alter' && table) {
    issues.push(...inspectAlter(stmt, table, schema));
  } else if (type === 'create') {
    issues.push(...inspectCreate(stmt, schema));
  } else if (type === 'drop' && table) {
    issues.push({
      severity: 'CRITICAL',
      category: 'OPERATION_ON_LARGE_TABLE',
      tableName: table.tableName,
      columnName: null,
      message: `DROP on '${table.tableName}'. This is irreversible without a backup.`,
      recommendation:
        'Take a fresh backup before dropping. Prefer renaming the table (RENAME TABLE old TO old_archive) for 7+ days to confirm nothing breaks, then drop the archive.',
      details: { rowCount: table.rowCount },
    });
  }

  return issues;
}

function inspectAlter(
  stmt: Record<string, unknown>,
  table: InspectedTable,
  schema: QuerySchemaContext,
): ValidatedIssue[] {
  const issues: ValidatedIssue[] = [];
  // node-sql-parser exposes ALTER actions in `expr` (array).
  const exprs = Array.isArray(stmt.expr) ? (stmt.expr as Array<Record<string, unknown>>) : [];

  for (const expr of exprs) {
    const action = String(expr.action ?? '').toLowerCase();
    const resource = String(expr.resource ?? '').toLowerCase();

    if (action === 'add' && resource === 'column') {
      issues.push(...inspectAddColumn(expr, table));
    } else if (action === 'drop' && resource === 'column') {
      const colName = readColumnName(expr);
      const dbCol = colName ? findColumn(table, colName) : null;
      if (!dbCol) {
        issues.push({
          severity: 'HIGH',
          category: 'COLUMN_NOT_FOUND',
          tableName: table.tableName,
          columnName: colName,
          message: `Column '${colName}' does not exist on '${table.tableName}'.`,
          recommendation: 'Re-run the inspector to refresh the snapshot, or check spelling.',
          details: null,
        });
      } else {
        issues.push({
          severity: 'HIGH',
          category: 'OPERATION_ON_LARGE_TABLE',
          tableName: table.tableName,
          columnName: dbCol.columnName,
          message: `DROP COLUMN on '${table.tableName}'. Reads and writes to this column from app code will fail immediately after.`,
          recommendation:
            'Stage the change: deploy code that stops reading/writing the column → wait for full rollout → THEN drop the column. Otherwise rollback requires re-adding the column AND restoring data from backup.',
          details: { rowCount: table.rowCount },
        });
      }
    } else if (action === 'modify' || action === 'change') {
      // MODIFY/CHANGE COLUMN — at minimum flag if the column doesn't exist.
      const colName = readColumnName(expr);
      const dbCol = colName ? findColumn(table, colName) : null;
      if (!dbCol) {
        issues.push({
          severity: 'HIGH',
          category: 'COLUMN_NOT_FOUND',
          tableName: table.tableName,
          columnName: colName,
          message: `Column '${colName}' does not exist on '${table.tableName}'.`,
          recommendation: 'Re-run the inspector to refresh the snapshot, or check spelling.',
          details: null,
        });
      }
    } else if (action === 'add' && resource === 'index') {
      // CREATE INDEX-style additions.
      const indexName = String(expr.index ?? expr.name ?? '');
      if (indexName && table.indexes.some((i) => i.indexName.toLowerCase() === indexName.toLowerCase())) {
        issues.push({
          severity: 'MEDIUM',
          category: 'INDEX_ALREADY_EXISTS',
          tableName: table.tableName,
          columnName: null,
          message: `Index '${indexName}' already exists on '${table.tableName}'.`,
          recommendation: 'Pick a different name or drop the existing index first.',
          details: null,
        });
      }
    }
  }

  // Large-table ALTER is always a flag.
  if (table.rowCount && table.rowCount > (schema.largeTableThreshold ?? 1_000_000)) {
    issues.push({
      severity: 'HIGH',
      category: 'OPERATION_ON_LARGE_TABLE',
      tableName: table.tableName,
      columnName: null,
      message: `ALTER on a large table (~${formatRows(table.rowCount)} rows). Direct ALTER may hold metadata locks long enough to stall writers.`,
      recommendation:
        'Use gh-ost or pt-online-schema-change. For ADD COLUMN with default NULL on InnoDB 8.0+, instant DDL may still apply — verify with EXPLAIN/SHOW first.',
      details: { rowCount: table.rowCount, suggestedTool: 'gh-ost' },
    });
  }

  return issues;
}

function inspectAddColumn(expr: Record<string, unknown>, table: InspectedTable): ValidatedIssue[] {
  const issues: ValidatedIssue[] = [];
  const colName = readColumnName(expr);
  if (!colName) return issues;

  // Already exists?
  const existing = findColumn(table, colName);
  if (existing) {
    issues.push({
      severity: 'CRITICAL',
      category: 'COLUMN_ALREADY_EXISTS',
      tableName: table.tableName,
      columnName: colName,
      message: `Column '${colName}' already exists on '${table.tableName}' as ${existing.columnType}.`,
      recommendation:
        'Use ALTER TABLE ... MODIFY COLUMN if you intended to change the existing column, or drop the ADD COLUMN clause.',
      details: { currentType: existing.columnType },
    });
    return issues;
  }

  // Datatype heuristics — reuses Phase 4 ideas inline.
  const definition = expr.definition as Record<string, unknown> | undefined;
  const dataTypeRaw = String((definition?.dataType as string | undefined) ?? '').toLowerCase();
  const lengthRaw = (definition?.length as number | undefined) ?? null;
  const nullableValue = (definition?.nullable as Record<string, unknown> | undefined) ?? null;
  const isNotNull = nullableValue && nullableValue.type === 'not null';

  // Oversized VARCHAR(N) on a short-domain name.
  if (dataTypeRaw === 'varchar' && typeof lengthRaw === 'number' && lengthRaw >= 100) {
    const suggested = suggestForShortDomain(colName, lengthRaw);
    if (suggested) {
      issues.push({
        severity: 'MEDIUM',
        category: 'OVERSIZED_VARCHAR',
        tableName: table.tableName,
        columnName: colName,
        message: `New column '${colName}' is VARCHAR(${lengthRaw}) but its name suggests a small fixed domain.`,
        recommendation: `Consider ${suggested.suggested} instead. ${suggested.reason}`,
        details: { currentType: `VARCHAR(${lengthRaw})`, suggestedType: suggested.suggested },
      });
    }
  }

  // FK-shaped column that's nullable.
  if (/_id$/.test(colName.toLowerCase()) && colName.toLowerCase() !== 'id' && !isNotNull) {
    issues.push({
      severity: 'MEDIUM',
      category: 'NULLABLE_FOREIGN_KEY',
      tableName: table.tableName,
      columnName: colName,
      message: `New foreign-key-style column '${colName}' allows NULL.`,
      recommendation:
        'If the parent relation is required, declare NOT NULL with a sensible default. If optional, document why.',
      details: null,
    });
  }

  // NOT NULL without default on a non-empty table — will fail on existing rows.
  const hasDefault = definition?.default_val != null;
  if (isNotNull && !hasDefault && (table.rowCount ?? 0) > 0) {
    issues.push({
      severity: 'CRITICAL',
      category: 'BAD_DEFAULT',
      tableName: table.tableName,
      columnName: colName,
      message:
        `Adding NOT NULL column '${colName}' to a table with ${formatRows(table.rowCount ?? 0)} existing rows ` +
        `WITHOUT a default value. MySQL will fail the ALTER unless every row already has a value.`,
      recommendation:
        'Pick one: (a) add the column as NULLABLE first → backfill → ALTER to NOT NULL; (b) add a sensible DEFAULT in the same ALTER.',
      details: { rowCount: table.rowCount },
    });
  }

  return issues;
}

function inspectCreate(
  stmt: Record<string, unknown>,
  schema: QuerySchemaContext,
): ValidatedIssue[] {
  // Best-effort: CREATE TABLE where the table already exists.
  const tableName = readTargetTable(stmt);
  if (!tableName) return [];
  const existing = findTable(schema, tableName);
  if (!existing) return [];
  return [
    {
      severity: 'HIGH',
      category: 'COLUMN_ALREADY_EXISTS',
      tableName,
      columnName: null,
      message: `Table '${tableName}' already exists in '${schema.databaseName}'.`,
      recommendation: 'Use CREATE TABLE IF NOT EXISTS or rename the new table.',
      details: { existingColumnCount: existing.columns.length },
    },
  ];
}

// ---- helpers --------------------------------------------------------------

function readTargetTable(stmt: Record<string, unknown>): string | null {
  // CREATE/ALTER/DROP all set `table` as an array of { table, db, ... }.
  const t = stmt.table;
  if (Array.isArray(t) && t.length > 0) {
    const t0 = t[0];
    if (t0 && typeof t0 === 'object' && typeof (t0 as Record<string, unknown>).table === 'string') {
      return (t0 as Record<string, unknown>).table as string;
    }
  }
  if (typeof t === 'string') return t;
  return null;
}

function readColumnName(expr: Record<string, unknown>): string | null {
  // ALTER actions encode the column under various shapes depending on parser version.
  const direct = expr.column;
  if (typeof direct === 'string') return direct;
  if (direct && typeof direct === 'object' && typeof (direct as Record<string, unknown>).column === 'string') {
    return (direct as Record<string, unknown>).column as string;
  }
  // Sometimes nested under `definition.column.column`.
  const def = expr.definition as Record<string, unknown> | undefined;
  if (def && def.column && typeof def.column === 'object') {
    const inner = def.column as Record<string, unknown>;
    if (typeof inner.column === 'string') return inner.column;
  }
  return null;
}

function findTable(schema: QuerySchemaContext, name: string): InspectedTable | null {
  const lower = name.toLowerCase();
  return schema.tables.find((t) => t.tableName.toLowerCase() === lower) ?? null;
}

function findColumn(table: InspectedTable, name: string): InspectedColumn | null {
  const lower = name.toLowerCase();
  return table.columns.find((c) => c.columnName.toLowerCase() === lower) ?? null;
}

interface ShortDomainHint {
  suggested: string;
  reason: string;
}

function suggestForShortDomain(columnName: string, _currentLength: number): ShortDomainHint | null {
  const lower = columnName.toLowerCase();
  if (/(mobile|phone|contact_number)/.test(lower)) {
    return {
      suggested: 'CHAR(10) or VARCHAR(15)',
      reason: 'Indian mobile numbers fit in 10 digits; international E.164 fits in 15.',
    };
  }
  if (/(country|locale|iso|currency)_?(code)?$/.test(lower)) {
    return { suggested: 'CHAR(2) or CHAR(3)', reason: 'ISO codes are fixed length.' };
  }
  if (/(zipcode|pincode|postal_code)/.test(lower)) {
    return { suggested: 'VARCHAR(10)', reason: 'Postal codes globally fit in 10 chars.' };
  }
  if (/(otp|pin)/.test(lower)) {
    return { suggested: 'CHAR(6)', reason: 'OTP/PINs are typically 4–8 fixed-length digits.' };
  }
  if (/(status|state|kind|type)$/.test(lower)) {
    return { suggested: 'VARCHAR(32) or ENUM', reason: 'State columns have a small, fixed domain.' };
  }
  return null;
}

function formatRows(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

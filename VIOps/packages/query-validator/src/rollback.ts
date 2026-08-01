import { Parser } from 'node-sql-parser';

const sqlParser = new Parser();

/**
 * Generates a text-only rollback SQL for the forward statement.
 *
 * Coverage:
 *   - ALTER TABLE ADD COLUMN x  →  ALTER TABLE DROP COLUMN x
 *   - ALTER TABLE DROP COLUMN x →  manual rollback REQUIRED (no inverse without a backup)
 *   - ALTER TABLE ADD INDEX i   →  ALTER TABLE DROP INDEX i
 *   - CREATE TABLE t            →  DROP TABLE t
 *   - DROP TABLE t              →  manual rollback REQUIRED (restore from backup)
 *   - INSERT INTO t (...)       →  best-effort DELETE if a PK can be inferred; otherwise manual
 *   - UPDATE / DELETE           →  manual rollback REQUIRED (needs original row snapshot)
 *
 * IMPORTANT: This output is text-only. Phase 6 never executes the rollback
 * automatically. The user reviews and runs it themselves if needed.
 */
export function generateRollback(sql: string): string | null {
  let ast: unknown;
  try {
    ast = sqlParser.astify(sql, { database: 'MySQL' });
  } catch {
    return null;
  }
  const stmts = Array.isArray(ast) ? ast : [ast];
  if (stmts.length === 0) return null;
  const first = stmts[0];
  if (!first || typeof first !== 'object') return null;
  const obj = first as Record<string, unknown>;
  const type = String(obj.type ?? '').toLowerCase();

  switch (type) {
    case 'alter':
      return rollbackAlter(obj);
    case 'create':
      return rollbackCreate(obj);
    case 'drop':
      return notReversible(
        'DROP TABLE / DROP INDEX is not auto-reversible. Restore from a backup if needed.',
      );
    case 'insert':
      return rollbackInsert(obj);
    case 'update':
    case 'delete':
      return notReversible(
        `${type.toUpperCase()} cannot be reversed automatically without the original row data. ` +
          'Take a backup or snapshot BEFORE running, OR write a manual rollback that restores the affected rows.',
      );
    case 'select':
      return null; // SELECT has no rollback.
    default:
      return null;
  }
}

function rollbackAlter(stmt: Record<string, unknown>): string | null {
  const tableName = readTable(stmt.table);
  if (!tableName) return null;
  const exprs = Array.isArray(stmt.expr) ? (stmt.expr as Array<Record<string, unknown>>) : [];
  const lines: string[] = [];
  const manualParts: string[] = [];

  for (const expr of exprs) {
    const action = String(expr.action ?? '').toLowerCase();
    const resource = String(expr.resource ?? '').toLowerCase();

    if (action === 'add' && resource === 'column') {
      const colName = readColumnName(expr);
      if (colName) lines.push(`ALTER TABLE \`${tableName}\` DROP COLUMN \`${colName}\`;`);
    } else if (action === 'drop' && resource === 'column') {
      const colName = readColumnName(expr);
      manualParts.push(
        `-- MANUAL ROLLBACK REQUIRED for DROP COLUMN ${colName ?? '?'} on ${tableName}: ` +
          `the column data was deleted. Restore from a backup, then ALTER TABLE ${tableName} ADD COLUMN ${colName ?? '?'} ....`,
      );
    } else if (action === 'add' && resource === 'index') {
      const indexName = String(expr.index ?? expr.name ?? '');
      if (indexName) lines.push(`ALTER TABLE \`${tableName}\` DROP INDEX \`${indexName}\`;`);
    } else if (action === 'drop' && resource === 'index') {
      const indexName = String(expr.index ?? expr.name ?? '');
      manualParts.push(
        `-- MANUAL ROLLBACK REQUIRED for DROP INDEX ${indexName} on ${tableName}: ` +
          `recreate the index with the original column list and definition.`,
      );
    } else if (action === 'modify' || action === 'change') {
      const colName = readColumnName(expr);
      manualParts.push(
        `-- MANUAL ROLLBACK REQUIRED for MODIFY/CHANGE COLUMN ${colName ?? '?'} on ${tableName}: ` +
          `you must reissue ALTER TABLE with the PRIOR column definition (datatype, nullable, default). ` +
          `Snapshot the column definition BEFORE running the forward query.`,
      );
    }
  }

  if (lines.length === 0 && manualParts.length === 0) return null;
  return [...lines, ...manualParts].join('\n');
}

function rollbackCreate(stmt: Record<string, unknown>): string | null {
  const tableName = readTable(stmt.table);
  if (!tableName) return null;
  // CREATE TABLE → DROP TABLE is "safe" only if the create just succeeded and
  // no other writes happened. Caller (user) decides.
  return `DROP TABLE \`${tableName}\`;`;
}

function rollbackInsert(stmt: Record<string, unknown>): string | null {
  const tableName = readTable(stmt.table);
  if (!tableName) return null;
  return notReversible(
    `INSERT INTO ${tableName}: to roll back, DELETE the inserted row(s) using a unique key (id, uuid, etc.). ` +
      'If the insert used auto_increment, capture LAST_INSERT_ID() output during execution.',
  );
}

function notReversible(note: string): string {
  return `-- ${note}`;
}

function readTable(t: unknown): string | null {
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
  const direct = expr.column;
  if (typeof direct === 'string') return direct;
  if (direct && typeof direct === 'object' && typeof (direct as Record<string, unknown>).column === 'string') {
    return (direct as Record<string, unknown>).column as string;
  }
  const def = expr.definition as Record<string, unknown> | undefined;
  if (def && def.column && typeof def.column === 'object') {
    const inner = def.column as Record<string, unknown>;
    if (typeof inner.column === 'string') return inner.column;
  }
  return null;
}

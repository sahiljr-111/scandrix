import { Parser } from 'node-sql-parser';

const sqlParser = new Parser();

/**
 * Returns the unique table names referenced by a SQL statement (or batch).
 * Used by the API's Query Analyzer to decide which tables to live-fetch from
 * INFORMATION_SCHEMA so validation always runs against current schema, not a
 * stale snapshot.
 *
 * Returns an empty array if the SQL is unparseable — callers fall back to the
 * snapshot for the validator's regular "UNPARSEABLE_SQL" reporting path.
 */
export function extractReferencedTables(sql: string): string[] {
  let entries: string[] = [];
  try {
    entries = sqlParser.tableList(sql, { database: 'MySQL' });
  } catch {
    return [];
  }
  // node-sql-parser returns rows shaped like "<stmt>::<schema>::<table>".
  // The schema part is often the literal string "null" for unqualified refs.
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of entries) {
    const parts = entry.split('::');
    const name = parts[parts.length - 1];
    if (!name || name === 'null') continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}

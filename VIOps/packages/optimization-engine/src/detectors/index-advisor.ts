import type {
  InspectedIndex,
  InspectedTable,
  InspectionResult,
  QueryColumnReference,
} from '@scandrix/shared-types';
import type { OptimizationFindingOutput } from '../engine.js';

interface AdvisorInput {
  snapshot: InspectionResult;
  tablesByName: Map<string, InspectedTable>;
  queryColumns: QueryColumnReference[];
}

/** Tables with more than this many secondary indexes get flagged for review. */
const OVER_INDEXING_THRESHOLD = 8;

/**
 * Index advisor. Five detection passes:
 *   1. MISSING_INDEX        — queries filter on column(s) with no covering index
 *   2. DUPLICATE_INDEX      — exact-duplicate or prefix-redundant indexes
 *   3. UNUSED_INDEX         — non-PK index with no observed query referencing it
 *   4. OVER_INDEXING        — table carries too many secondary indexes
 *   5. WRONG_COMPOSITE_ORDERING — leading column is low-selectivity (heuristic)
 */
export function detectIndexFindings(input: AdvisorInput): OptimizationFindingOutput[] {
  const out: OptimizationFindingOutput[] = [];

  // Group query columns by table for fast lookup.
  const queriesByTable = groupQueriesByTable(input.queryColumns);

  for (const table of input.snapshot.tables) {
    detectMissingIndexes(table, queriesByTable, out);
    detectDuplicateIndexes(table, out);
    detectUnusedIndexes(table, queriesByTable, out);
    detectOverIndexing(table, out);
    detectWrongCompositeOrdering(table, queriesByTable, out);
  }

  return out;
}

// ---- 1. MISSING_INDEX ----------------------------------------------------

function detectMissingIndexes(
  table: InspectedTable,
  queriesByTable: Map<string, QueryColumnReference[]>,
  out: OptimizationFindingOutput[],
): void {
  const queries = queriesByTable.get(table.tableName.toLowerCase()) ?? [];
  if (queries.length === 0) return;

  // Bucket queries by the *set* of WHERE columns they filter on. We only
  // recommend single-column or composite-of-N indexes that appear repeatedly.
  const filterUsage = new Map<string, { columns: string[]; count: number; firstSeen: QueryColumnReference }>();
  for (const q of queries) {
    if (q.whereColumns.length === 0) continue;
    const key = q.whereColumns
      .map((c) => c.toLowerCase())
      .sort()
      .join('|');
    const entry = filterUsage.get(key);
    if (entry) {
      entry.count++;
    } else {
      filterUsage.set(key, { columns: q.whereColumns, count: 1, firstSeen: q });
    }
  }

  const existingIndexes = table.indexes;

  for (const usage of filterUsage.values()) {
    if (!hasCoveringIndex(existingIndexes, usage.columns)) {
      // Severity scales with observed frequency. 1 use = INFO, 2-3 = LOW, ≥4 = MEDIUM.
      const severity =
        usage.count >= 4 ? 'MEDIUM' : usage.count >= 2 ? 'LOW' : 'INFO';
      const suggestedName = `idx_${table.tableName}_${usage.columns.map((c) => c.toLowerCase()).join('_')}`;
      out.push({
        severity,
        area: 'INDEX',
        category: 'MISSING_INDEX',
        tableName: table.tableName,
        columnName: usage.columns.length === 1 ? (usage.columns[0] ?? null) : null,
        indexName: suggestedName,
        columns: usage.columns,
        details: {
          observedQueryCount: usage.count,
          firstSeenFile: usage.firstSeen.filePath,
          firstSeenLine: usage.firstSeen.lineNumber,
        },
        impactEstimate: {
          impact: usage.count >= 4 ? 'high' : usage.count >= 2 ? 'medium' : 'low',
          notes: `Observed ${usage.count} query call site(s) filtering on (${usage.columns.join(', ')}).`,
        },
        message:
          `Table '${table.tableName}' has ${usage.count} observed query(ies) filtering on ` +
          `(${usage.columns.join(', ')}) with no covering index.`,
        recommendation:
          `Consider adding an index on (${usage.columns.join(', ')}). On a hot read path this is ` +
          `typically a 10×–100× latency improvement. On large tables, deploy via gh-ost / pt-osc.`,
        suggestedSql:
          `ALTER TABLE \`${table.tableName}\` ADD INDEX \`${suggestedName}\` ` +
          `(${usage.columns.map((c) => `\`${c}\``).join(', ')});`,
      });
    }
  }
}

function hasCoveringIndex(indexes: InspectedIndex[], targetCols: string[]): boolean {
  const targetLower = targetCols.map((c) => c.toLowerCase());
  for (const idx of indexes) {
    const idxCols = idx.columns.map((c) => c.columnName.toLowerCase());
    // A covering index uses targetCols as a prefix in some order. To stay
    // conservative (B-tree indexes are order-sensitive), accept the index
    // when ALL target columns appear among the leading N columns of the index,
    // where N == targetCols.length.
    if (targetLower.length > idxCols.length) continue;
    const leading = new Set(idxCols.slice(0, targetLower.length));
    if (targetLower.every((c) => leading.has(c))) return true;
  }
  return false;
}

// ---- 2. DUPLICATE_INDEX --------------------------------------------------

function detectDuplicateIndexes(
  table: InspectedTable,
  out: OptimizationFindingOutput[],
): void {
  const nonPk = table.indexes.filter((i) => !i.isPrimary);
  for (let i = 0; i < nonPk.length; i++) {
    const a = nonPk[i]!;
    const aCols = a.columns.map((c) => c.columnName.toLowerCase());
    for (let j = i + 1; j < nonPk.length; j++) {
      const b = nonPk[j]!;
      const bCols = b.columns.map((c) => c.columnName.toLowerCase());
      const status = compareIndexes(aCols, bCols, a.isUnique, b.isUnique);
      if (status === 'EQUAL') {
        out.push(buildDuplicateFinding(table, a, b, 'EQUAL'));
      } else if (status === 'A_PREFIX_OF_B') {
        out.push(buildDuplicateFinding(table, a, b, 'PREFIX'));
      } else if (status === 'B_PREFIX_OF_A') {
        out.push(buildDuplicateFinding(table, b, a, 'PREFIX'));
      }
    }
  }
}

type IndexComparison = 'EQUAL' | 'A_PREFIX_OF_B' | 'B_PREFIX_OF_A' | 'UNRELATED';

function compareIndexes(
  a: string[],
  b: string[],
  aUnique: boolean,
  bUnique: boolean,
): IndexComparison {
  // Uniqueness changes semantics — a unique index is NOT redundant with a
  // non-unique prefix index even if it's a prefix.
  if (aUnique !== bUnique) return 'UNRELATED';
  if (a.length === b.length) {
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return 'UNRELATED';
    return 'EQUAL';
  }
  if (a.length < b.length) {
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return 'UNRELATED';
    return 'A_PREFIX_OF_B';
  }
  for (let i = 0; i < b.length; i++) if (a[i] !== b[i]) return 'UNRELATED';
  return 'B_PREFIX_OF_A';
}

function buildDuplicateFinding(
  table: InspectedTable,
  redundant: InspectedIndex,
  superseding: InspectedIndex,
  kind: 'EQUAL' | 'PREFIX',
): OptimizationFindingOutput {
  const cols = redundant.columns.map((c) => c.columnName);
  return {
    severity: kind === 'EQUAL' ? 'MEDIUM' : 'LOW',
    area: 'INDEX',
    category: 'DUPLICATE_INDEX',
    tableName: table.tableName,
    columnName: null,
    indexName: redundant.indexName,
    columns: cols,
    details: {
      kind,
      supersedingIndex: superseding.indexName,
      supersedingColumns: superseding.columns.map((c) => c.columnName),
    },
    impactEstimate: {
      impact: 'low',
      notes:
        `Dropping the redundant index reduces write amplification on inserts/updates ` +
        `and reclaims storage.`,
    },
    message:
      kind === 'EQUAL'
        ? `Index '${redundant.indexName}' is an exact duplicate of '${superseding.indexName}' on '${table.tableName}'.`
        : `Index '${redundant.indexName}' is a prefix of '${superseding.indexName}' on '${table.tableName}' — the wider index already covers the same lookups.`,
    recommendation:
      `Drop '${redundant.indexName}' after confirming the wider index handles all access patterns. ` +
      `On a large table, use a brief read-test against EXPLAIN before/after to verify.`,
    suggestedSql: `ALTER TABLE \`${table.tableName}\` DROP INDEX \`${redundant.indexName}\`;`,
  };
}

// ---- 3. UNUSED_INDEX -----------------------------------------------------

function detectUnusedIndexes(
  table: InspectedTable,
  queriesByTable: Map<string, QueryColumnReference[]>,
  out: OptimizationFindingOutput[],
): void {
  const queries = queriesByTable.get(table.tableName.toLowerCase()) ?? [];
  // Build a set of columns referenced anywhere by queries on this table.
  const referenced = new Set<string>();
  for (const q of queries) {
    for (const c of q.whereColumns) referenced.add(c.toLowerCase());
    for (const c of q.joinColumns) referenced.add(c.toLowerCase());
    for (const c of q.orderByColumns) referenced.add(c.toLowerCase());
    for (const c of q.groupByColumns) referenced.add(c.toLowerCase());
  }

  for (const idx of table.indexes) {
    if (idx.isPrimary) continue;
    if (idx.isUnique) continue; // Unique constraints are correctness, not perf.

    const leading = idx.columns[0];
    if (!leading) continue;
    if (referenced.has(leading.columnName.toLowerCase())) continue;

    out.push({
      // INFO only: we only see queries from THIS repo. Other services may use it.
      severity: 'INFO',
      area: 'INDEX',
      category: 'UNUSED_INDEX',
      tableName: table.tableName,
      columnName: null,
      indexName: idx.indexName,
      columns: idx.columns.map((c) => c.columnName),
      details: { leadingColumn: leading.columnName, queriesObserved: queries.length },
      impactEstimate: {
        impact: 'low',
        notes:
          `Dropping reclaims storage and reduces write amplification. ` +
          `Confirm no other service uses it before dropping.`,
      },
      message:
        `Index '${idx.indexName}' on (${idx.columns.map((c) => c.columnName).join(', ')}) ` +
        `appears unused based on queries observed in this repository.`,
      recommendation:
        `Verify with INFORMATION_SCHEMA.STATISTICS index-cardinality counts and ` +
        `performance_schema.table_io_waits_summary_by_index_usage in production before dropping. ` +
        `Other microservices may rely on this index.`,
      suggestedSql: `-- Verify usage in production first, then:\nALTER TABLE \`${table.tableName}\` DROP INDEX \`${idx.indexName}\`;`,
    });
  }
}

// ---- 4. OVER_INDEXING ----------------------------------------------------

function detectOverIndexing(
  table: InspectedTable,
  out: OptimizationFindingOutput[],
): void {
  const secondaryCount = table.indexes.filter((i) => !i.isPrimary).length;
  if (secondaryCount > OVER_INDEXING_THRESHOLD) {
    out.push({
      severity: 'LOW',
      area: 'INDEX',
      category: 'OVER_INDEXING',
      tableName: table.tableName,
      columnName: null,
      indexName: null,
      columns: null,
      details: {
        secondaryIndexCount: secondaryCount,
        threshold: OVER_INDEXING_THRESHOLD,
      },
      impactEstimate: {
        impact: 'medium',
        notes:
          `Each additional index increases the cost of every INSERT/UPDATE/DELETE. ` +
          `Tables with > ${OVER_INDEXING_THRESHOLD} secondary indexes typically have at least ` +
          `2–3 that can be consolidated or dropped.`,
      },
      message:
        `Table '${table.tableName}' has ${secondaryCount} secondary index(es) — over the ` +
        `${OVER_INDEXING_THRESHOLD} threshold.`,
      recommendation:
        `Review each index for genuine usage (see UNUSED_INDEX findings on the same table) and ` +
        `consolidate composite indexes whose leading columns overlap.`,
      suggestedSql: null,
    });
  }
}

// ---- 5. WRONG_COMPOSITE_ORDERING -----------------------------------------

function detectWrongCompositeOrdering(
  table: InspectedTable,
  queriesByTable: Map<string, QueryColumnReference[]>,
  out: OptimizationFindingOutput[],
): void {
  const queries = queriesByTable.get(table.tableName.toLowerCase()) ?? [];
  if (queries.length === 0) return;

  for (const idx of table.indexes) {
    if (idx.isPrimary) continue;
    if (idx.columns.length < 2) continue;

    const leading = idx.columns[0]!.columnName.toLowerCase();
    // Count how many observed queries filter on the leading column.
    let usesLeading = 0;
    let usesNonLeading = 0;
    for (const q of queries) {
      const where = new Set(q.whereColumns.map((c) => c.toLowerCase()));
      if (where.has(leading)) {
        usesLeading++;
      } else if (idx.columns.slice(1).some((c) => where.has(c.columnName.toLowerCase()))) {
        usesNonLeading++;
      }
    }

    // If queries filter on a non-leading column more often than the leading one,
    // the order is likely wrong.
    if (usesNonLeading > usesLeading && usesNonLeading >= 2) {
      out.push({
        severity: 'LOW',
        area: 'INDEX',
        category: 'WRONG_COMPOSITE_ORDERING',
        tableName: table.tableName,
        columnName: null,
        indexName: idx.indexName,
        columns: idx.columns.map((c) => c.columnName),
        details: {
          usesLeading,
          usesNonLeading,
        },
        impactEstimate: {
          impact: 'medium',
          notes:
            `Queries that don't filter on the leading column of a composite index ` +
            `cannot use the index (B-tree left-prefix rule).`,
        },
        message:
          `Composite index '${idx.indexName}' leads with '${idx.columns[0]!.columnName}', but ` +
          `${usesNonLeading} query(ies) filter on a later column while only ${usesLeading} ` +
          `filter on the leading column.`,
        recommendation:
          `Reorder the index so the most-filtered column is first. Validate by running EXPLAIN ` +
          `on the affected queries against the new order in a staging environment.`,
        suggestedSql: null,
      });
    }
  }
}

// ---- helpers -------------------------------------------------------------

function groupQueriesByTable(refs: QueryColumnReference[]): Map<string, QueryColumnReference[]> {
  const map = new Map<string, QueryColumnReference[]>();
  for (const r of refs) {
    if (!r.tableName) continue;
    const key = r.tableName.toLowerCase();
    const list = map.get(key) ?? [];
    list.push(r);
    map.set(key, list);
  }
  return map;
}

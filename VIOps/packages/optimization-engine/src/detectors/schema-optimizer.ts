import type { InspectedColumn, InspectedTable, InspectionResult } from '@scandrix/shared-types';
import type { OptimizationFindingOutput } from '../engine.js';

interface SchemaInput {
  snapshot: InspectionResult;
}

/**
 * Schema-quality detectors. Each is pure (snapshot-only) — no workspace
 * access, no LLM. Findings are conservative and reviewable.
 */
export function detectSchemaFindings(input: SchemaInput): OptimizationFindingOutput[] {
  const out: OptimizationFindingOutput[] = [];
  for (const table of input.snapshot.tables) {
    for (const col of table.columns) {
      detectWrongDatatype(table, col, out);
      detectOversizedDatatype(table, col, out);
      detectNullableMisuse(table, col, out);
      detectBadDefault(table, col, out);
    }
  }
  return out;
}

// ---- WRONG_DATATYPE -------------------------------------------------------

function detectWrongDatatype(
  table: InspectedTable,
  col: InspectedColumn,
  out: OptimizationFindingOutput[],
): void {
  const name = col.columnName.toLowerCase();
  const t = col.normalizedType;

  // FLOAT/DOUBLE used for money: classic precision-loss footgun.
  const looksLikeMoney =
    /(amount|price|fee|cost|total|balance|revenue|sub_?total|paid|invoice|refund)/i.test(name);
  if (looksLikeMoney && (t.kind === 'FLOAT' || t.kind === 'DOUBLE')) {
    out.push({
      severity: 'HIGH',
      area: 'SCHEMA',
      category: 'WRONG_DATATYPE',
      tableName: table.tableName,
      columnName: col.columnName,
      indexName: null,
      columns: null,
      details: { currentType: col.columnType, suggestedType: 'DECIMAL(12,2)' },
      impactEstimate: {
        impact: 'high',
        notes:
          `Floating-point types lose precision on accumulating arithmetic — this is the canonical ` +
          `production bug for currency columns.`,
      },
      message:
        `Column '${col.columnName}' looks like a monetary amount but is stored as ${t.kind}. ` +
        `Floating-point introduces rounding error on every arithmetic operation.`,
      recommendation:
        `Migrate to DECIMAL(P, S) — e.g. DECIMAL(12, 2). Coordinate with finance / app code ` +
        `for cents-vs-units convention, and run via gh-ost / pt-osc on large tables.`,
      suggestedSql:
        `-- Verify range first; pick precision/scale that fits your largest value.\n` +
        `ALTER TABLE \`${table.tableName}\` MODIFY COLUMN \`${col.columnName}\` DECIMAL(12,2);`,
    });
  }

  // VARCHAR / CHAR for is_*/has_* flags that should be BOOLEAN/TINYINT.
  if (
    /^(is_|has_|can_|should_|enabled$|active$)/.test(name) &&
    (t.kind === 'STRING' || t.kind === 'CHAR')
  ) {
    out.push({
      severity: 'MEDIUM',
      area: 'SCHEMA',
      category: 'WRONG_DATATYPE',
      tableName: table.tableName,
      columnName: col.columnName,
      indexName: null,
      columns: null,
      details: { currentType: col.columnType, suggestedType: 'TINYINT(1)' },
      impactEstimate: {
        impact: 'medium',
        notes: `Boolean-shaped columns stored as strings waste space and resist correct indexing.`,
      },
      message:
        `Column '${col.columnName}' looks boolean-shaped but is stored as ${col.columnType}.`,
      recommendation:
        `Migrate to TINYINT(1) (= Sequelize BOOLEAN). Validate string values map cleanly to 0/1 ` +
        `first; backfill via a controlled migration.`,
      suggestedSql:
        `-- Backfill expected values first, then:\n` +
        `ALTER TABLE \`${table.tableName}\` MODIFY COLUMN \`${col.columnName}\` TINYINT(1) NOT NULL;`,
    });
  }

  // status / state / role columns as wide VARCHAR — usually small enum-like.
  if (/(status|state|role|kind|type$)/i.test(name) && t.kind === 'STRING' && (t.length ?? 0) > 64) {
    out.push({
      severity: 'LOW',
      area: 'SCHEMA',
      category: 'WRONG_DATATYPE',
      tableName: table.tableName,
      columnName: col.columnName,
      indexName: null,
      columns: null,
      details: { currentType: col.columnType, suggestedType: 'ENUM(...) or VARCHAR(32)' },
      impactEstimate: {
        impact: 'low',
        notes: `Status-like columns tend to have a tiny domain; wide VARCHAR wastes index space.`,
      },
      message:
        `Column '${col.columnName}' looks like a small enum but is ${col.columnType}.`,
      recommendation:
        `Audit distinct values: if < 16, prefer ENUM(...) or a lookup table. Otherwise tighten ` +
        `VARCHAR length to the max observed value + slack.`,
      suggestedSql: null,
    });
  }
}

// ---- OVERSIZED_DATATYPE ---------------------------------------------------

function detectOversizedDatatype(
  table: InspectedTable,
  col: InspectedColumn,
  out: OptimizationFindingOutput[],
): void {
  const t = col.normalizedType;

  // VARCHAR(255) is the Sequelize default — frequently left in place for fields
  // that are demonstrably short (codes, slugs). Flag only when the name suggests
  // a short-domain value.
  if (t.kind === 'STRING' && (t.length ?? 0) >= 255) {
    const name = col.columnName.toLowerCase();
    const looksShort =
      /(code$|slug$|currency|country|locale|iso|gender|abbrev|symbol|short_name|tag$|key$)/i.test(name);
    if (looksShort) {
      out.push({
        severity: 'LOW',
        area: 'SCHEMA',
        category: 'OVERSIZED_DATATYPE',
        tableName: table.tableName,
        columnName: col.columnName,
        indexName: null,
        columns: null,
        details: { currentType: col.columnType },
        impactEstimate: {
          impact: 'low',
          notes:
            `Wider VARCHAR widens index entries proportionally. On hot lookup columns, ` +
            `tightening can shrink the index by 50%+.`,
        },
        message:
          `Column '${col.columnName}' is VARCHAR(${t.length}) but the name suggests a short value.`,
        recommendation:
          `SELECT MAX(LENGTH(${col.columnName})) FROM ${table.tableName}; — if the actual max ` +
          `is small, tighten the column length.`,
        suggestedSql: null,
      });
    }
  }

  // TEXT on what looks like a short field (name/title/email) is excessive.
  if (t.kind === 'TEXT') {
    const name = col.columnName.toLowerCase();
    if (/(name$|title$|email$|phone$|slug$)/i.test(name)) {
      out.push({
        severity: 'LOW',
        area: 'SCHEMA',
        category: 'OVERSIZED_DATATYPE',
        tableName: table.tableName,
        columnName: col.columnName,
        indexName: null,
        columns: null,
        details: { currentType: col.columnType },
        impactEstimate: {
          impact: 'low',
          notes: `TEXT columns are stored off-row and cannot use a regular index without a prefix length.`,
        },
        message:
          `Column '${col.columnName}' is TEXT but the name suggests a short, indexable value.`,
        recommendation: `Migrate to VARCHAR(N) with N chosen to fit the actual max length.`,
        suggestedSql: null,
      });
    }
  }
}

// ---- NULLABLE_MISUSE ------------------------------------------------------

function detectNullableMisuse(
  table: InspectedTable,
  col: InspectedColumn,
  out: OptimizationFindingOutput[],
): void {
  if (!col.isNullable) return;
  const name = col.columnName.toLowerCase();

  // Foreign-key style columns (ends with _id) that allow NULL — often a bug
  // when the FK is genuinely required.
  if (/_id$/.test(name) && name !== 'id') {
    out.push({
      severity: 'MEDIUM',
      area: 'SCHEMA',
      category: 'NULLABLE_MISUSE',
      tableName: table.tableName,
      columnName: col.columnName,
      indexName: null,
      columns: null,
      details: { currentNullable: true },
      impactEstimate: {
        impact: 'medium',
        notes:
          `Optional foreign keys force every consumer to handle NULL — frequently masks data ` +
          `consistency bugs that surface as silent dropped joins.`,
      },
      message:
        `Foreign-key column '${col.columnName}' allows NULL. If a parent reference is required ` +
        `at the business level, NOT NULL enforces it.`,
      recommendation:
        `Audit: is NULL a legitimate state? If yes, document it. If no, backfill and migrate to ` +
        `NOT NULL.`,
      suggestedSql: null,
    });
  }

  // Status / state columns nullable — usually a bug.
  if (/(status|state)$/.test(name)) {
    out.push({
      severity: 'MEDIUM',
      area: 'SCHEMA',
      category: 'NULLABLE_MISUSE',
      tableName: table.tableName,
      columnName: col.columnName,
      indexName: null,
      columns: null,
      details: { currentNullable: true },
      impactEstimate: {
        impact: 'medium',
        notes: `Three-state booleans (true/false/null) almost always become a source of bugs.`,
      },
      message:
        `State column '${col.columnName}' is nullable. Status fields should typically have a ` +
        `defined default (e.g. 'pending', 'active') rather than NULL.`,
      recommendation:
        `Set a sensible NOT NULL default after backfilling existing rows.`,
      suggestedSql: null,
    });
  }
}

// ---- BAD_DEFAULT ----------------------------------------------------------

function detectBadDefault(
  table: InspectedTable,
  col: InspectedColumn,
  out: OptimizationFindingOutput[],
): void {
  const name = col.columnName.toLowerCase();

  // created_at / updated_at without a default — should usually be CURRENT_TIMESTAMP.
  if (/^(created_at|updated_at)$/i.test(name)) {
    if (!col.columnDefault && !/current_timestamp/i.test(col.extra ?? '')) {
      out.push({
        severity: 'LOW',
        area: 'SCHEMA',
        category: 'BAD_DEFAULT',
        tableName: table.tableName,
        columnName: col.columnName,
        indexName: null,
        columns: null,
        details: { currentDefault: null },
        impactEstimate: {
          impact: 'low',
          notes:
            `Without CURRENT_TIMESTAMP, every inserter has to remember to set the value, ` +
            `which inevitably gets missed.`,
        },
        message:
          `Audit timestamp '${col.columnName}' has no default. Inserters must explicitly set it.`,
        recommendation:
          `Set DEFAULT CURRENT_TIMESTAMP (and for updated_at, ON UPDATE CURRENT_TIMESTAMP).`,
        suggestedSql:
          name === 'created_at'
            ? `ALTER TABLE \`${table.tableName}\` MODIFY COLUMN \`${col.columnName}\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP;`
            : `ALTER TABLE \`${table.tableName}\` MODIFY COLUMN \`${col.columnName}\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP;`,
      });
    }
  }

  // Boolean / TINYINT(1) without default — most apps assume 0/false on insert.
  if (col.normalizedType.kind === 'BOOLEAN' && !col.isNullable && col.columnDefault === null) {
    out.push({
      severity: 'INFO',
      area: 'SCHEMA',
      category: 'BAD_DEFAULT',
      tableName: table.tableName,
      columnName: col.columnName,
      indexName: null,
      columns: null,
      details: { currentDefault: null },
      impactEstimate: {
        impact: 'low',
        notes: `NOT NULL booleans without defaults force every inserter to set the value explicitly.`,
      },
      message: `NOT NULL boolean '${col.columnName}' has no default value.`,
      recommendation: `Add DEFAULT 0 (or 1) depending on the safer/more common state.`,
      suggestedSql: null,
    });
  }
}

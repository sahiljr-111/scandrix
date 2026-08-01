import type {
  DriftCategory,
  DriftSeverity,
  InspectedColumn,
  InspectedTable,
  InspectionResult,
  NormalizedDataType,
  ParsedColumn,
  ParsedIndex,
  ParsedSequelizeModel,
} from '@scandrix/shared-types';
import { isTypeCompatible } from './type-compare.js';

export interface DetectDriftInput {
  /** Models extracted from source by Phase 1's Sequelize parser. */
  models: ParsedSequelizeModel[];
  /** Live DB schema snapshot from the MySQL inspector. */
  snapshot: InspectionResult;
  /**
   * When true, report EXTRA_TABLE findings (tables in DB with no model).
   * Defaults to true — useful for spotting tables a service no longer manages.
   *
   * The user's micro-services architecture means many tables in a DB may be
   * owned by *other* services; consumers should weight EXTRA_TABLE findings
   * as INFO only.
   */
  reportExtraTables?: boolean;
}

export interface DriftFindingOutput {
  severity: DriftSeverity;
  category: DriftCategory;
  modelName: string | null;
  tableName: string | null;
  columnName: string | null;
  indexName: string | null;
  modelValue: unknown;
  dbValue: unknown;
  message: string;
  recommendation: string;
}

/**
 * Compares parsed Sequelize models against the live DB snapshot and emits
 * structured findings. Per the project safety contract (DB = source of truth),
 * every recommendation points at fixing the model — never the DB.
 */
export function detectDrift(input: DetectDriftInput): DriftFindingOutput[] {
  const { models, snapshot, reportExtraTables = true } = input;
  const findings: DriftFindingOutput[] = [];

  // Index DB tables by lowercased name — MySQL identifiers are case-insensitive
  // by default on Linux/macOS lower_case_table_names settings.
  const tablesByName = new Map<string, InspectedTable>();
  for (const t of snapshot.tables) {
    tablesByName.set(t.tableName.toLowerCase(), t);
  }

  // Track which tables are covered by a model — used to surface EXTRA_TABLE.
  const coveredTableNames = new Set<string>();

  for (const model of models) {
    const dbTable = tablesByName.get(model.tableName.toLowerCase());
    if (!dbTable) {
      findings.push({
        severity: 'CRITICAL',
        category: 'MISSING_TABLE',
        modelName: model.modelName,
        tableName: model.tableName,
        columnName: null,
        indexName: null,
        modelValue: { tableName: model.tableName, filePath: model.filePath },
        dbValue: null,
        message: `Model ${model.modelName} expects table '${model.tableName}' but it does not exist in the database.`,
        recommendation:
          `Either rename the model's tableName to match an existing table, or remove/archive the model. ` +
          `If the table was renamed in the DB, update model options.tableName to the new name.`,
      });
      continue;
    }
    coveredTableNames.add(dbTable.tableName.toLowerCase());

    compareColumns(model, dbTable, findings);
    compareIndexes(model, dbTable, findings);
  }

  if (reportExtraTables) {
    for (const t of snapshot.tables) {
      if (!coveredTableNames.has(t.tableName.toLowerCase())) {
        findings.push({
          severity: 'INFO',
          category: 'EXTRA_TABLE',
          modelName: null,
          tableName: t.tableName,
          columnName: null,
          indexName: null,
          modelValue: null,
          dbValue: { rowCount: t.rowCount, engine: t.engine },
          message: `Table '${t.tableName}' exists in the database but no Sequelize model maps to it in this repository.`,
          recommendation:
            `Either add a model that owns this table, or verify it is managed by another service. ` +
            `In a microservices architecture this is often expected.`,
        });
      }
    }
  }

  return findings;
}

function compareColumns(
  model: ParsedSequelizeModel,
  dbTable: InspectedTable,
  findings: DriftFindingOutput[],
): void {
  const dbColumnsByName = new Map<string, InspectedColumn>();
  for (const c of dbTable.columns) {
    dbColumnsByName.set(c.columnName.toLowerCase(), c);
  }
  const modelColumnsByName = new Map<string, ParsedColumn>();
  for (const c of model.columns) {
    modelColumnsByName.set(c.columnName.toLowerCase(), c);
  }

  // Missing in DB (model says it exists, DB disagrees).
  for (const mCol of model.columns) {
    const dbCol = dbColumnsByName.get(mCol.columnName.toLowerCase());
    if (!dbCol) {
      findings.push({
        severity: 'CRITICAL',
        category: 'MISSING_COLUMN_IN_DB',
        modelName: model.modelName,
        tableName: model.tableName,
        columnName: mCol.columnName,
        indexName: null,
        modelValue: { type: mCol.rawType, allowNull: mCol.allowNull },
        dbValue: null,
        message: `Model column '${mCol.fieldName}' (db: '${mCol.columnName}') is missing from table '${dbTable.tableName}'.`,
        recommendation:
          `Remove the column from the model, OR (if the column needs to exist) coordinate with the DBA to add it ` +
          `to the live schema via a controlled migration. Code reading/writing this field will fail at runtime.`,
      });
      continue;
    }

    compareColumnDetails(model, mCol, dbCol, findings);
  }

  // Extra in DB.
  for (const dbCol of dbTable.columns) {
    const mCol = modelColumnsByName.get(dbCol.columnName.toLowerCase());
    if (!mCol) {
      findings.push({
        severity: 'LOW',
        category: 'EXTRA_COLUMN_IN_DB',
        modelName: model.modelName,
        tableName: model.tableName,
        columnName: dbCol.columnName,
        indexName: null,
        modelValue: null,
        dbValue: { type: dbCol.columnType, nullable: dbCol.isNullable },
        message: `Column '${dbCol.columnName}' exists in '${dbTable.tableName}' but is not declared on model ${model.modelName}.`,
        recommendation:
          `Add the column to the model so the ORM is aware of it (with appropriate type/nullable/default). ` +
          `If the column is genuinely deprecated/unused, document its retention or schedule removal via migration.`,
      });
    }
  }
}

function compareColumnDetails(
  model: ParsedSequelizeModel,
  mCol: ParsedColumn,
  dbCol: InspectedColumn,
  findings: DriftFindingOutput[],
): void {
  const baseFields = {
    modelName: model.modelName,
    tableName: model.tableName,
    columnName: dbCol.columnName,
    indexName: null,
  };

  // --- Type compatibility ---
  const typeResult = isTypeCompatible(mCol.type, dbCol.normalizedType);
  if (!typeResult.compatible) {
    const category = mapMismatchToCategory(typeResult.mismatch);
    const severity = mapMismatchToSeverity(typeResult.mismatch);
    findings.push({
      ...baseFields,
      severity,
      category,
      modelValue: typeLabel(mCol.type, mCol.rawType),
      dbValue: typeLabel(dbCol.normalizedType, dbCol.columnType),
      message: buildTypeMismatchMessage(typeResult.mismatch, mCol, dbCol),
      recommendation:
        `Update the model's column type to match the DB (${dbCol.columnType}). ` +
        `The database is the source of truth — never alter the DB to match the model in production.`,
    });
  }

  // --- Nullability ---
  if (mCol.allowNull !== dbCol.isNullable) {
    // If model says nullable but DB says NOT NULL → MEDIUM (code might insert null and fail)
    // If model says NOT NULL but DB says nullable → LOW (selects work, but TS types might be wrong)
    const severity: DriftSeverity = mCol.allowNull && !dbCol.isNullable ? 'MEDIUM' : 'LOW';
    findings.push({
      ...baseFields,
      severity,
      category: 'NULLABLE_MISMATCH',
      modelValue: { allowNull: mCol.allowNull },
      dbValue: { isNullable: dbCol.isNullable },
      message:
        `Column '${dbCol.columnName}' nullability differs: ` +
        `model says ${mCol.allowNull ? 'allowNull: true' : 'allowNull: false'}, ` +
        `DB is ${dbCol.isNullable ? 'NULL' : 'NOT NULL'}.`,
      recommendation: dbCol.isNullable
        ? `Set allowNull: true on the model column to match the DB.`
        : `Set allowNull: false on the model column to match the DB.`,
    });
  }

  // --- Primary key ---
  if (mCol.primaryKey !== dbCol.isPrimaryKey) {
    findings.push({
      ...baseFields,
      severity: 'CRITICAL',
      category: 'PRIMARY_KEY_MISMATCH',
      modelValue: { primaryKey: mCol.primaryKey },
      dbValue: { isPrimaryKey: dbCol.isPrimaryKey },
      message:
        `Column '${dbCol.columnName}' primary-key flag differs: ` +
        `model=${mCol.primaryKey}, DB=${dbCol.isPrimaryKey}.`,
      recommendation: dbCol.isPrimaryKey
        ? `Mark this column as primaryKey: true on the model.`
        : `Remove primaryKey: true from this model column.`,
    });
  }

  // --- Unique (single-column) ---
  const modelUnique = mCol.unique !== false;
  if (modelUnique !== dbCol.isUnique && !dbCol.isPrimaryKey) {
    findings.push({
      ...baseFields,
      severity: 'MEDIUM',
      category: 'UNIQUE_MISMATCH',
      modelValue: { unique: mCol.unique },
      dbValue: { isUnique: dbCol.isUnique },
      message:
        `Column '${dbCol.columnName}' uniqueness differs: ` +
        `model says ${JSON.stringify(mCol.unique)}, DB ${dbCol.isUnique ? 'has' : 'does not have'} a single-column unique index.`,
      recommendation: dbCol.isUnique
        ? `Set unique: true on the model column to reflect the DB's uniqueness constraint.`
        : `Remove unique: true from the model — the DB does not enforce this. ` +
          `Code relying on uniqueness will see duplicates.`,
    });
  }

  // --- Default value ---
  if (!areDefaultsEquivalent(mCol, dbCol)) {
    findings.push({
      ...baseFields,
      severity: 'LOW',
      category: 'DEFAULT_MISMATCH',
      modelValue: { defaultValueRaw: mCol.defaultValueRaw, defaultValueKind: mCol.defaultValueKind },
      dbValue: { columnDefault: dbCol.columnDefault, extra: dbCol.extra },
      message:
        `Column '${dbCol.columnName}' default value differs. ` +
        `Model: ${mCol.defaultValueRaw ?? 'none'}; DB: ${dbCol.columnDefault ?? 'none'}.`,
      recommendation:
        `Align the model's defaultValue with the DB default to avoid divergent INSERT behavior.`,
    });
  }

  // --- Charset / collation (only for string-ish columns where these are meaningful) ---
  if (isStringLikeType(dbCol.normalizedType)) {
    // Model rarely declares charset/collation, so we don't penalize that case.
    // We only fire if model HAS a charset/collation that differs from DB's.
    // For Phase 2 we only do collation comparison when the table-level collation
    // differs from the column's — most schemas inherit from the table.
    if (dbCol.collation && dbCol.collation !== model.schemaName /* placeholder check */) {
      // No-op for now — keeping the hook so a future iteration can add charset
      // hints once we capture per-column charset on the model side.
    }
  }
}

function compareIndexes(
  model: ParsedSequelizeModel,
  dbTable: InspectedTable,
  findings: DriftFindingOutput[],
): void {
  // Compare by the *fields* signature, not the index name (Sequelize often
  // omits names; MySQL auto-generates them).
  const dbIndexBySig = new Map<string, InspectedTable['indexes'][number]>();
  for (const idx of dbTable.indexes) {
    const sig = indexSignature(
      idx.columns.map((c) => c.columnName),
      idx.isUnique,
    );
    dbIndexBySig.set(sig, idx);
  }

  const modelIndexBySig = new Map<string, ParsedIndex>();
  for (const idx of model.indexes) {
    const sig = indexSignature(idx.fields, idx.unique);
    modelIndexBySig.set(sig, idx);
  }

  // Missing in DB.
  for (const [sig, mIdx] of modelIndexBySig) {
    if (!dbIndexBySig.has(sig)) {
      findings.push({
        severity: 'MEDIUM',
        category: 'MISSING_INDEX',
        modelName: model.modelName,
        tableName: model.tableName,
        columnName: null,
        indexName: mIdx.name,
        modelValue: { fields: mIdx.fields, unique: mIdx.unique },
        dbValue: null,
        message:
          `Model declares an index on (${mIdx.fields.join(', ')})${mIdx.unique ? ' [UNIQUE]' : ''} ` +
          `but the DB has no matching index.`,
        recommendation:
          `Remove the index from the model's options OR ask DBA to add the index ` +
          `via a controlled migration (consider gh-ost / pt-osc on large tables).`,
      });
    }
  }

  // Extra in DB — INFO only; perf indexes are commonly added in production
  // without code changes, and that's fine.
  for (const [sig, dbIdx] of dbIndexBySig) {
    if (dbIdx.isPrimary) continue; // PK is implicit
    if (!modelIndexBySig.has(sig)) {
      findings.push({
        severity: 'INFO',
        category: 'EXTRA_INDEX_IN_DB',
        modelName: model.modelName,
        tableName: model.tableName,
        columnName: null,
        indexName: dbIdx.indexName,
        modelValue: null,
        dbValue: {
          fields: dbIdx.columns.map((c) => c.columnName),
          unique: dbIdx.isUnique,
        },
        message:
          `DB has index '${dbIdx.indexName}' on (${dbIdx.columns.map((c) => c.columnName).join(', ')})` +
          `${dbIdx.isUnique ? ' [UNIQUE]' : ''} not declared in the model.`,
        recommendation:
          `Declare this index in the model's options.indexes so future migrations don't drop it. ` +
          `If it's a temporary perf index, add a comment in the model documenting it.`,
      });
    }
  }
}

function indexSignature(fields: string[], unique: boolean): string {
  // Order matters for composite indexes; do NOT sort.
  return `${unique ? 'U' : 'N'}:${fields.map((f) => f.toLowerCase()).join(',')}`;
}

function mapMismatchToCategory(mismatch: ReturnType<typeof isTypeCompatible>['mismatch']): DriftCategory {
  switch (mismatch) {
    case 'KIND':
      return 'TYPE_MISMATCH';
    case 'LENGTH':
      return 'LENGTH_MISMATCH';
    case 'PRECISION':
    case 'SCALE':
      return 'PRECISION_MISMATCH';
    case 'UNSIGNED':
      return 'TYPE_MISMATCH';
    case 'ENUM_VALUES':
      return 'ENUM_VALUES_MISMATCH';
    case 'TEXT_SIZE':
    case 'BLOB_SIZE':
      return 'LENGTH_MISMATCH';
    case 'DATE_PRECISION':
      return 'PRECISION_MISMATCH';
    case null:
      return 'TYPE_MISMATCH';
  }
}

function mapMismatchToSeverity(mismatch: ReturnType<typeof isTypeCompatible>['mismatch']): DriftSeverity {
  switch (mismatch) {
    case 'KIND':
    case 'ENUM_VALUES':
    case 'UNSIGNED':
      return 'CRITICAL';
    case 'PRECISION':
    case 'SCALE':
      return 'HIGH';
    case 'LENGTH':
    case 'TEXT_SIZE':
    case 'BLOB_SIZE':
      return 'MEDIUM';
    case 'DATE_PRECISION':
      return 'LOW';
    case null:
      return 'LOW';
  }
}

function buildTypeMismatchMessage(
  mismatch: ReturnType<typeof isTypeCompatible>['mismatch'],
  mCol: ParsedColumn,
  dbCol: InspectedColumn,
): string {
  const prefix = `Column '${dbCol.columnName}' type differs:`;
  const modelLabel = typeLabel(mCol.type, mCol.rawType);
  const dbLabel = typeLabel(dbCol.normalizedType, dbCol.columnType);
  switch (mismatch) {
    case 'KIND':
      return `${prefix} model says ${modelLabel}, DB is ${dbLabel}.`;
    case 'LENGTH':
      return `${prefix} length differs — model says ${modelLabel}, DB is ${dbLabel}.`;
    case 'PRECISION':
    case 'SCALE':
      return `${prefix} numeric precision/scale differs — model: ${modelLabel}, DB: ${dbLabel}.`;
    case 'UNSIGNED':
      return `${prefix} signedness differs — model: ${modelLabel}, DB: ${dbLabel}.`;
    case 'ENUM_VALUES':
      return `${prefix} ENUM value lists differ — model: ${modelLabel}, DB: ${dbLabel}.`;
    case 'TEXT_SIZE':
    case 'BLOB_SIZE':
      return `${prefix} size variant differs — model: ${modelLabel}, DB: ${dbLabel}.`;
    case 'DATE_PRECISION':
      return `${prefix} fractional-seconds precision differs — model: ${modelLabel}, DB: ${dbLabel}.`;
    default:
      return `${prefix} model: ${modelLabel}, DB: ${dbLabel}.`;
  }
}

function typeLabel(type: NormalizedDataType, raw: string): string {
  switch (type.kind) {
    case 'STRING':
    case 'CHAR':
      return `${type.kind}(${type.length ?? '?'})`;
    case 'DECIMAL':
    case 'FLOAT':
    case 'DOUBLE':
      return `${type.kind}(${type.precision ?? '?'}, ${type.scale ?? '?'})`;
    case 'INTEGER':
      return `INTEGER${type.unsigned ? ' UNSIGNED' : ''}`;
    case 'BIGINT':
    case 'TINYINT':
    case 'SMALLINT':
    case 'MEDIUMINT':
      return `${type.kind}${type.unsigned ? ' UNSIGNED' : ''}`;
    case 'ENUM':
      return `ENUM(${type.values.map((v) => `'${v}'`).join(',')})`;
    case 'TEXT':
      return type.size ? `${type.size}TEXT` : 'TEXT';
    case 'BLOB':
      return type.size ? `${type.size}BLOB` : 'BLOB';
    case 'DATE':
      return type.precision !== null ? `DATETIME(${type.precision})` : 'DATETIME';
    case 'UNKNOWN':
      return raw;
    default:
      return type.kind;
  }
}

function areDefaultsEquivalent(model: ParsedColumn, db: InspectedColumn): boolean {
  // Auto-managed defaults — anywhere DB has CURRENT_TIMESTAMP / NOW and model has SequelizeNOW.
  if (
    model.defaultValueKind === 'now' &&
    (matchesNow(db.columnDefault) || /current_timestamp/i.test(db.extra ?? ''))
  ) {
    return true;
  }
  // auto_increment is reflected on the DB side via EXTRA, not COLUMN_DEFAULT.
  if (model.autoIncrement && /auto_increment/i.test(db.extra ?? '')) {
    return true;
  }
  // Both unset.
  if (model.defaultValueRaw == null && db.columnDefault == null) return true;
  // Model unset but DB has a default — surface as a finding.
  if (model.defaultValueRaw == null || db.columnDefault == null) return false;

  // Trim quotes from model literal (the parser stores JSON.stringify of literals).
  const modelRaw = stripQuotes(model.defaultValueRaw).toLowerCase();
  const dbRaw = String(db.columnDefault).toLowerCase();
  return modelRaw === dbRaw;
}

function matchesNow(s: string | null): boolean {
  if (!s) return false;
  return /^(current_timestamp|now\(\)|current_timestamp\(\d*\))$/i.test(s);
}

function stripQuotes(s: string): string {
  if (s.length >= 2 && (s[0] === '"' || s[0] === "'") && s[s.length - 1] === s[0]) {
    return s.substring(1, s.length - 1);
  }
  return s;
}

function isStringLikeType(t: NormalizedDataType): boolean {
  return (
    t.kind === 'STRING' ||
    t.kind === 'CHAR' ||
    t.kind === 'TEXT' ||
    t.kind === 'ENUM'
  );
}

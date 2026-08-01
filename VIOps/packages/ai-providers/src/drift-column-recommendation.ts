/**
 * Builds a one-line drift fix recommendation from live DB analysis.
 * Routes by drift category — type/length logic only applies to type drift.
 */

export interface ColumnNullabilityStats {
  hasNullValues: boolean;
  nullCount: number;
  totalRows: number;
}

export interface DriftColumnMetadata {
  modelPrimaryKey: boolean;
  modelAutoIncrement: boolean;
  dbPrimaryKey: boolean;
  dbAutoIncrement: boolean;
}

export interface DriftColumnRecommendationInput {
  columnName: string;
  category: string;
  modelValue: unknown;
  dbValue: unknown;
  sampleValues: string[];
  maxSampleLength: number;
  minSampleLength: number;
  meaningfulRowCount: number;
  distinctCount: number;
  nullStats?: ColumnNullabilityStats | null;
  columnMeta?: DriftColumnMetadata | null;
}

export function buildDriftColumnRecommendation(input: DriftColumnRecommendationInput): string {
  switch (input.category) {
    case 'NULLABLE_MISMATCH':
      return recommendNullability(input);
    case 'LENGTH_MISMATCH':
      return recommendLengthMismatch(input);
    case 'TYPE_MISMATCH':
      return recommendTypeMismatch(input);
    case 'PRIMARY_KEY_MISMATCH':
      return recommendPrimaryKey(input);
    case 'UNIQUE_MISMATCH':
      return recommendUnique(input);
    case 'DEFAULT_MISMATCH':
      return recommendDefault(input);
    default:
      return recommendGeneric(input);
  }
}

function recommendNullability(input: DriftColumnRecommendationInput): string {
  const { columnName, nullStats } = input;

  if (!nullStats) {
    return `Set allowNull on ${columnName} to match the DB — could not read NULL counts from production.`;
  }

  if (nullStats.hasNullValues) {
    return `Set allowNull: true on ${columnName} in the model — ${nullStats.nullCount} of ${nullStats.totalRows} rows are NULL in production.`;
  }

  return `Set allowNull: false on ${columnName} in the model — all ${nullStats.totalRows} rows have a value (no NULLs found in production).`;
}

function recommendLengthMismatch(input: DriftColumnRecommendationInput): string {
  const {
    columnName,
    modelValue,
    dbValue,
    sampleValues,
    maxSampleLength,
    minSampleLength,
    meaningfulRowCount,
  } = input;

  const examples = formatExamples(sampleValues);
  const modelLen = parseVarcharLength(modelValue);
  const dbLen = parseVarcharLength(dbValue);

  if (sampleValues.length === 0) {
    return `Align ${columnName} string length in the model with the DB — no non-empty values found to measure; model ${stringifyType(modelValue)}, DB ${stringifyType(dbValue)}.`;
  }

  if (maxSampleLength > (dbLen ?? 0)) {
    const keepLen = Math.max(modelLen ?? 0, maxSampleLength, dbLen ?? 0);
    return `Keep ${columnName} as DataTypes.STRING(${keepLen}) in the model — sampled values ${examples} reach ${maxSampleLength} chars, exceeding DB VARCHAR(${dbLen}).`;
  }

  return `Change ${columnName} to DataTypes.STRING(${dbLen}) in the model — all ${meaningfulRowCount} sampled non-empty values ${examples} fit within ${dbLen} chars (longest: ${maxSampleLength}, shortest: ${minSampleLength}).`;
}

function recommendTypeMismatch(input: DriftColumnRecommendationInput): string {
  if (isSurrogateKeyColumn(input.columnName, input.columnMeta)) {
    return recommendSurrogateKeyType(input);
  }

  const { columnName, modelValue, dbValue, sampleValues, maxSampleLength, distinctCount, meaningfulRowCount } =
    input;
  const examples = formatExamples(sampleValues);
  const modelType = stringifyType(modelValue);
  const dbType = stringifyType(dbValue);

  if (sampleValues.length === 0) {
    return `Update ${columnName} type in the model to match the DB — model ${modelType}, DB ${dbType}; no non-empty production values to analyze.`;
  }

  const numeric = analyzeNumericPattern(sampleValues);
  if (numeric.allSingleDigit) {
    return `Change ${columnName} to DataTypes.TINYINT in the model — ${meaningfulRowCount} non-empty rows sampled, values are ${examples}.`;
  }
  if (numeric.allInteger) {
    const maxNum = Math.max(...sampleValues.map((v) => parseInt(v, 10)));
    const type =
      maxNum <= 127 ? 'TINYINT' : maxNum <= 32767 ? 'SMALLINT' : maxNum <= 2147483647 ? 'INTEGER' : 'BIGINT';
    return `Change ${columnName} to DataTypes.${type} in the model — sampled values ${examples} (numeric, max ${maxNum}); model ${modelType}, DB ${dbType}.`;
  }

  if (maxSampleLength <= 1 && distinctCount <= 10) {
    return `Change ${columnName} to DataTypes.CHAR(1) or DataTypes.ENUM(...) in the model — sampled values are short codes: ${examples} (${distinctCount} distinct).`;
  }

  return `Update ${columnName} in the model to match actual data — sampled values ${examples} (longest ${maxSampleLength} chars); model ${modelType}, DB ${dbType}.`;
}

function recommendPrimaryKey(input: DriftColumnRecommendationInput): string {
  const dbPk = parseFlag(input.dbValue, 'isPrimaryKey');
  return `Set primaryKey: ${dbPk} on ${input.columnName} in the model to match the DB${dbPk ? '' : ' (column is not a primary key in production)'}.`;
}

function recommendUnique(input: DriftColumnRecommendationInput): string {
  const dbUnique = parseFlag(input.dbValue, 'isUnique');
  return `Set unique: ${dbUnique} on ${input.columnName} in the model to match the DB.`;
}

function recommendDefault(input: DriftColumnRecommendationInput): string {
  const modelDefault = parseNested(input.modelValue, 'defaultValueRaw');
  const dbDefault = parseNested(input.dbValue, 'columnDefault');
  return `Align ${input.columnName} default in the model with the DB — model default ${modelDefault ?? 'none'}, DB default ${dbDefault ?? 'none'}.`;
}

function isSurrogateKeyColumn(columnName: string, meta: DriftColumnMetadata | null | undefined): boolean {
  if (columnName.toLowerCase() === 'id') return true;
  if (meta?.modelPrimaryKey || meta?.dbPrimaryKey) return true;
  return false;
}

/**
 * PK / auto-increment id columns must not be sized from current row values.
 * Match the DB type (typically BIGINT) and ensure PK + autoIncrement flags.
 */
function recommendSurrogateKeyType(input: DriftColumnRecommendationInput): string {
  const { columnName, dbValue, columnMeta } = input;
  const meta = columnMeta ?? {
    modelPrimaryKey: false,
    modelAutoIncrement: false,
    dbPrimaryKey: false,
    dbAutoIncrement: false,
  };
  const dbType = stringifyType(dbValue);
  const sequelizeType = mapDbIntegerToSequelize(dbType);
  const modelAttrs: string[] = [];

  const shouldBePk = columnName.toLowerCase() === 'id' || meta.dbPrimaryKey;
  const shouldBeAutoInc =
    meta.dbAutoIncrement || (columnName.toLowerCase() === 'id' && isIntegerDbType(dbType));

  if (shouldBePk && !meta.modelPrimaryKey) {
    modelAttrs.push('primaryKey: true');
  }
  if (shouldBeAutoInc && !meta.modelAutoIncrement) {
    modelAttrs.push('autoIncrement: true');
  }

  const attrSuffix = modelAttrs.length > 0 ? ` with ${modelAttrs.join(' and ')}` : '';
  return (
    `Change ${columnName} to DataTypes.${sequelizeType}${attrSuffix} in the model — ` +
    `match the DB (${dbType}); use BIGINT for auto-increment IDs that grow over time, not a smaller integer based on today's row count.`
  );
}

function isIntegerDbType(dbType: string): boolean {
  return /bigint|int|integer|smallint|tinyint|mediumint/i.test(dbType);
}

function mapDbIntegerToSequelize(dbType: string): string {
  const upper = dbType.toUpperCase();
  if (upper.includes('BIGINT')) return upper.includes('UNSIGNED') ? 'BIGINT.UNSIGNED' : 'BIGINT';
  if (upper.includes('MEDIUMINT')) return upper.includes('UNSIGNED') ? 'MEDIUMINT.UNSIGNED' : 'MEDIUMINT';
  if (upper.includes('SMALLINT')) return upper.includes('UNSIGNED') ? 'SMALLINT.UNSIGNED' : 'SMALLINT';
  if (upper.includes('TINYINT')) return upper.includes('UNSIGNED') ? 'TINYINT.UNSIGNED' : 'TINYINT';
  if (upper.includes('INT')) return upper.includes('UNSIGNED') ? 'INTEGER.UNSIGNED' : 'INTEGER';
  // Industry default for surrogate PK ids when DB type is unclear.
  return 'BIGINT';
}

function recommendGeneric(input: DriftColumnRecommendationInput): string {
  const { columnName, category, modelValue, dbValue } = input;
  return `Fix ${category} on ${columnName} in the model — model ${stringifyType(modelValue)}, DB ${stringifyType(dbValue)}.`;
}

function parseVarcharLength(typeLabel: unknown): number | null {
  if (typeof typeLabel !== 'string') return null;
  const m = typeLabel.match(/^(?:STRING|CHAR|VARCHAR)\((\d+)\)/i);
  return m ? parseInt(m[1]!, 10) : null;
}

function stringifyType(v: unknown): string {
  if (typeof v === 'string') return v;
  if (v === null || v === undefined) return 'unknown';
  return JSON.stringify(v);
}

function parseFlag(v: unknown, key: string): boolean {
  if (v && typeof v === 'object' && key in v) return Boolean((v as Record<string, unknown>)[key]);
  return false;
}

function parseNested(v: unknown, key: string): string | null {
  if (v && typeof v === 'object' && key in v) {
    const val = (v as Record<string, unknown>)[key];
    return val === null || val === undefined ? null : String(val);
  }
  return null;
}

function formatExamples(values: string[], max = 4): string {
  if (values.length === 0) return '(none)';
  const head = values.slice(0, max).map((v) => JSON.stringify(v));
  if (values.length <= max) return head.join(', ');
  return `${head.join(', ')}, +${values.length - max} more`;
}

function analyzeNumericPattern(values: string[]): { allInteger: boolean; allSingleDigit: boolean } {
  if (values.length === 0) return { allInteger: false, allSingleDigit: false };
  const allInteger = values.every((v) => /^-?\d+$/.test(v.trim()));
  const allSingleDigit =
    allInteger &&
    values.every((v) => {
      const n = parseInt(v, 10);
      return n >= 0 && n <= 9;
    });
  return { allInteger, allSingleDigit };
}

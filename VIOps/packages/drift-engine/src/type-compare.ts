import type { NormalizedDataType } from '@scandrix/shared-types';

export interface TypeCompareResult {
  /** True when the types describe the same shape (possibly with different params). */
  sameKind: boolean;
  /** True when both types can hold the same values without truncation/loss. */
  compatible: boolean;
  /** Specific mismatch detail. */
  mismatch:
    | null
    | 'KIND'
    | 'LENGTH'
    | 'PRECISION'
    | 'SCALE'
    | 'UNSIGNED'
    | 'ENUM_VALUES'
    | 'TEXT_SIZE'
    | 'DATE_PRECISION'
    | 'BLOB_SIZE';
}

/**
 * Type compatibility table between a model-declared type (from the Sequelize
 * parser) and a DB-observed type (from the MySQL inspector). The drift engine
 * treats source-of-truth as the DB, so "incompatible" findings point at
 * fixing the model.
 *
 * Compatible (non-drift) cases worth noting:
 *   - BOOLEAN ↔ TINYINT (any width)         — Sequelize maps BOOLEAN to TINYINT(1)
 *   - UUID / UUIDV4 ↔ CHAR(36)              — Sequelize stores UUIDs as CHAR(36)
 *   - DATE ↔ DATE precision N               — handled as DATE_PRECISION drift only when DB has fractional secs but model doesn't
 *   - INTEGER display width (length) differs — MySQL 8 ignores width; LOW severity drift
 */
export function isTypeCompatible(model: NormalizedDataType, db: NormalizedDataType): TypeCompareResult {
  // Equivalence shortcuts.
  if (areEquivalentKinds(model, db)) {
    return checkParams(model, db);
  }

  // BOOLEAN ↔ TINYINT — single, well-known cross-kind compatibility case.
  if (
    (model.kind === 'BOOLEAN' && db.kind === 'TINYINT') ||
    (model.kind === 'TINYINT' && db.kind === 'BOOLEAN')
  ) {
    return { sameKind: false, compatible: true, mismatch: null };
  }

  // UUID variants ↔ CHAR(36)
  if (
    (model.kind === 'UUID' || model.kind === 'UUIDV4') &&
    db.kind === 'CHAR' &&
    db.length === 36
  ) {
    return { sameKind: false, compatible: true, mismatch: null };
  }
  if (
    (db.kind === 'UUID' || db.kind === 'UUIDV4') &&
    model.kind === 'CHAR' &&
    model.length === 36
  ) {
    return { sameKind: false, compatible: true, mismatch: null };
  }

  return { sameKind: false, compatible: false, mismatch: 'KIND' };
}

function areEquivalentKinds(a: NormalizedDataType, b: NormalizedDataType): boolean {
  return a.kind === b.kind;
}

function checkParams(model: NormalizedDataType, db: NormalizedDataType): TypeCompareResult {
  // Identical kinds; now compare params.
  switch (model.kind) {
    case 'STRING':
    case 'CHAR': {
      const dbT = db as Extract<NormalizedDataType, { kind: 'STRING' | 'CHAR' }>;
      if (model.length !== dbT.length) {
        return { sameKind: true, compatible: false, mismatch: 'LENGTH' };
      }
      return { sameKind: true, compatible: true, mismatch: null };
    }
    case 'TEXT': {
      const dbT = db as Extract<NormalizedDataType, { kind: 'TEXT' }>;
      if (model.size !== dbT.size) {
        return { sameKind: true, compatible: false, mismatch: 'TEXT_SIZE' };
      }
      return { sameKind: true, compatible: true, mismatch: null };
    }
    case 'INTEGER':
    case 'BIGINT':
    case 'TINYINT':
    case 'SMALLINT':
    case 'MEDIUMINT': {
      const dbT = db as Extract<
        NormalizedDataType,
        { kind: 'INTEGER' | 'BIGINT' | 'TINYINT' | 'SMALLINT' | 'MEDIUMINT' }
      >;
      if (model.unsigned !== dbT.unsigned) {
        return { sameKind: true, compatible: false, mismatch: 'UNSIGNED' };
      }
      // INTEGER length (display width) is purely cosmetic in MySQL 8+; treat as compatible.
      return { sameKind: true, compatible: true, mismatch: null };
    }
    case 'FLOAT':
    case 'DOUBLE':
    case 'DECIMAL': {
      const dbT = db as Extract<NormalizedDataType, { kind: 'FLOAT' | 'DOUBLE' | 'DECIMAL' }>;
      if (model.precision !== dbT.precision) {
        return { sameKind: true, compatible: false, mismatch: 'PRECISION' };
      }
      if (model.scale !== dbT.scale) {
        return { sameKind: true, compatible: false, mismatch: 'SCALE' };
      }
      return { sameKind: true, compatible: true, mismatch: null };
    }
    case 'ENUM': {
      const dbT = db as Extract<NormalizedDataType, { kind: 'ENUM' }>;
      if (!arraysEqualOrdered(model.values, dbT.values)) {
        return { sameKind: true, compatible: false, mismatch: 'ENUM_VALUES' };
      }
      return { sameKind: true, compatible: true, mismatch: null };
    }
    case 'DATE': {
      const dbT = db as Extract<NormalizedDataType, { kind: 'DATE' }>;
      if ((model.precision ?? 0) !== (dbT.precision ?? 0)) {
        return { sameKind: true, compatible: false, mismatch: 'DATE_PRECISION' };
      }
      return { sameKind: true, compatible: true, mismatch: null };
    }
    case 'BLOB': {
      const dbT = db as Extract<NormalizedDataType, { kind: 'BLOB' }>;
      if (model.size !== dbT.size) {
        return { sameKind: true, compatible: false, mismatch: 'BLOB_SIZE' };
      }
      return { sameKind: true, compatible: true, mismatch: null };
    }
    case 'UNKNOWN': {
      // Both sides unknown — punt; the drift engine reports as INFO.
      return { sameKind: true, compatible: true, mismatch: null };
    }
    default:
      return { sameKind: true, compatible: true, mismatch: null };
  }
}

function arraysEqualOrdered(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

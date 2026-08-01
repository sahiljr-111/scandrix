import type { NormalizedDataType } from '@scandrix/shared-types';

/**
 * Parses a MySQL COLUMN_TYPE string (e.g. "varchar(100)", "int(11) unsigned",
 * "decimal(10,2)", "enum('a','b','c')", "datetime(3)") into the same
 * NormalizedDataType shape produced by the Sequelize parser. The drift engine
 * relies on shape-identity to compare like with like.
 *
 * Conventions:
 *   - `tinyint(1)` → BOOLEAN (matches Sequelize's DataTypes.BOOLEAN mapping)
 *   - `tinyint` (other widths or none) → TINYINT
 *   - `char(36)` stays CHAR; the drift engine treats CHAR(36) ≡ UUID as compatible
 *   - `set('a','b')`, `bit`, `year`, `point`, etc. → UNKNOWN (so drift surfaces them)
 */
export function normalizeMysqlColumnType(columnType: string): NormalizedDataType {
  const raw = columnType.trim();
  const lower = raw.toLowerCase();

  const unsigned = / unsigned\b/.test(lower);
  // Strip trailing modifiers ("unsigned", "zerofill") for cleaner head matching.
  const head = lower.replace(/\s+(unsigned|zerofill)\b/g, '').trim();

  // enum('a','b') / set('a','b') — parse contents before stripping parens.
  if (head.startsWith('enum(')) {
    return { kind: 'ENUM', values: parseEnumValues(head) };
  }
  if (head.startsWith('set(')) {
    return { kind: 'UNKNOWN', raw };
  }

  // Extract type name + numeric args.
  const m = /^([a-z][a-z0-9_]*)(?:\(([^)]*)\))?/i.exec(head);
  if (!m) return { kind: 'UNKNOWN', raw };
  const [, name, argsRaw] = m;
  const args = parseNumericArgs(argsRaw ?? '');

  switch (name) {
    case 'varchar':
    case 'varbinary':
      return { kind: 'STRING', length: args[0] ?? 255 };
    case 'char':
      return { kind: 'CHAR', length: args[0] ?? 255 };
    case 'binary':
      // No 1:1 in NormalizedDataType; closest semantic match is CHAR.
      return { kind: 'CHAR', length: args[0] ?? 1 };
    case 'tinytext':
      return { kind: 'TEXT', size: 'TINY' };
    case 'text':
      return { kind: 'TEXT', size: null };
    case 'mediumtext':
      return { kind: 'TEXT', size: 'MEDIUM' };
    case 'longtext':
      return { kind: 'TEXT', size: 'LONG' };
    case 'tinyint': {
      // tinyint(1) is Sequelize's BOOLEAN mapping.
      if (args[0] === 1) return { kind: 'BOOLEAN' };
      return { kind: 'TINYINT', unsigned };
    }
    case 'smallint':
      return { kind: 'SMALLINT', unsigned };
    case 'mediumint':
      return { kind: 'MEDIUMINT', unsigned };
    case 'int':
    case 'integer':
      return { kind: 'INTEGER', unsigned, length: args[0] ?? null };
    case 'bigint':
      return { kind: 'BIGINT', unsigned };
    case 'float':
      return { kind: 'FLOAT', precision: args[0] ?? null, scale: args[1] ?? null };
    case 'double':
    case 'real':
      return { kind: 'DOUBLE', precision: args[0] ?? null, scale: args[1] ?? null };
    case 'decimal':
    case 'numeric':
    case 'dec':
      return { kind: 'DECIMAL', precision: args[0] ?? null, scale: args[1] ?? null };
    case 'bool':
    case 'boolean':
      return { kind: 'BOOLEAN' };
    case 'date':
      return { kind: 'DATEONLY' };
    case 'datetime':
    case 'timestamp':
      return { kind: 'DATE', precision: args[0] ?? null };
    case 'time':
      return { kind: 'TIME' };
    case 'json':
      return { kind: 'JSON' };
    case 'tinyblob':
      return { kind: 'BLOB', size: 'TINY' };
    case 'blob':
      return { kind: 'BLOB', size: null };
    case 'mediumblob':
      return { kind: 'BLOB', size: 'MEDIUM' };
    case 'longblob':
      return { kind: 'BLOB', size: 'LONG' };
    case 'geometry':
    case 'point':
    case 'linestring':
    case 'polygon':
    case 'multipoint':
    case 'multilinestring':
    case 'multipolygon':
    case 'geometrycollection':
      return { kind: 'GEOMETRY' };
    default:
      return { kind: 'UNKNOWN', raw };
  }
}

function parseEnumValues(head: string): string[] {
  // head is like enum('a','b','c') (lowercased). Parse quoted segments.
  const open = head.indexOf('(');
  const close = head.lastIndexOf(')');
  if (open < 0 || close < 0) return [];
  const body = head.substring(open + 1, close);
  const values: string[] = [];
  // MySQL escapes single quotes as ''. Walk the string.
  let i = 0;
  while (i < body.length) {
    if (body[i] !== "'") {
      i++;
      continue;
    }
    let value = '';
    i++; // skip opening quote
    while (i < body.length) {
      if (body[i] === "'" && body[i + 1] === "'") {
        value += "'";
        i += 2;
        continue;
      }
      if (body[i] === "'") {
        i++;
        break;
      }
      value += body[i];
      i++;
    }
    values.push(value);
  }
  return values;
}

function parseNumericArgs(s: string): number[] {
  if (!s) return [];
  return s
    .split(',')
    .map((p) => p.trim())
    .filter((p) => /^-?\d+$/.test(p))
    .map((p) => Number(p));
}

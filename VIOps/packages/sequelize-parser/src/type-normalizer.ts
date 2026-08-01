import type * as t from '@babel/types';
import type { NormalizedDataType } from '@scandrix/shared-types';

/**
 * Translates a Babel AST expression representing a Sequelize datatype
 * (DataTypes.STRING(100), DataTypes.INTEGER.UNSIGNED, etc.) into a
 * structured NormalizedDataType.
 *
 * Falls back to { kind: 'UNKNOWN', raw } when the shape can't be recognized.
 */
export function normalizeDataType(node: t.Expression): NormalizedDataType {
  // --- DataTypes.X(args)
  if (node.type === 'CallExpression') {
    const calleeName = readMemberTail(node.callee);
    if (calleeName === null) return unknown(node);
    return buildWithArgs(calleeName.tail, calleeName.modifiers, node.arguments);
  }

  // --- DataTypes.X or DataTypes.X.UNSIGNED
  if (node.type === 'MemberExpression') {
    const m = readMemberTail(node);
    if (m === null) return unknown(node);
    return buildWithArgs(m.tail, m.modifiers, []);
  }

  // --- Bare identifier: STRING (destructured from DataTypes)
  if (node.type === 'Identifier') {
    return buildWithArgs(node.name, [], []);
  }

  // --- String literal: 'STRING(100)'
  if (node.type === 'StringLiteral') {
    return parseStringLiteralType(node.value);
  }

  // --- Object literal: { type: DataTypes.X, ... } — caller usually unwraps `.type`
  return unknown(node);
}

interface TailParse {
  /** The leaf type name, e.g. STRING / INTEGER / ENUM. */
  tail: string;
  /** Trailing modifiers: UNSIGNED, BINARY, ZEROFILL — applied in order. */
  modifiers: string[];
}

function readMemberTail(node: t.Node): TailParse | null {
  // Walk a MemberExpression chain inward, collecting names left-to-right.
  // Examples:
  //   DataTypes.STRING                        -> tail=STRING, modifiers=[]
  //   DataTypes.INTEGER.UNSIGNED              -> tail=INTEGER, modifiers=[UNSIGNED]
  //   Sequelize.DataTypes.STRING.BINARY       -> tail=STRING, modifiers=[BINARY]
  //   STRING                                  -> tail=STRING, modifiers=[]
  const parts: string[] = [];
  let cur: t.Node = node;
  while (cur.type === 'MemberExpression') {
    if (cur.property.type !== 'Identifier') return null;
    parts.unshift(cur.property.name);
    cur = cur.object;
  }
  if (cur.type === 'Identifier') {
    parts.unshift(cur.name);
  } else {
    return null;
  }

  // Drop any leading namespaces (Sequelize / DataTypes / sequelize).
  while (
    parts.length > 1 &&
    /^(sequelize|DataTypes|datatypes|Sequelize)$/.test(parts[0]!)
  ) {
    parts.shift();
  }

  if (parts.length === 0) return null;

  const TYPE_MODIFIERS = new Set(['UNSIGNED', 'ZEROFILL', 'BINARY']);
  // The first part is the type name; everything that follows is a modifier
  // (UNSIGNED/ZEROFILL/BINARY) or a sub-namespace we currently ignore.
  const tail = parts[0]!;
  const modifiers: string[] = [];
  for (let i = 1; i < parts.length; i++) {
    const p = parts[i]!;
    if (TYPE_MODIFIERS.has(p.toUpperCase())) modifiers.push(p.toUpperCase());
  }

  return { tail, modifiers };
}

function buildWithArgs(
  rawTail: string,
  modifiers: string[],
  args: ReadonlyArray<t.Node>,
): NormalizedDataType {
  const tail = rawTail.toUpperCase();
  const isUnsigned = modifiers.includes('UNSIGNED');

  switch (tail) {
    case 'STRING': {
      const len = numericArg(args, 0);
      return { kind: 'STRING', length: len ?? 255 };
    }
    case 'CHAR': {
      const len = numericArg(args, 0);
      return { kind: 'CHAR', length: len ?? 255 };
    }
    case 'TEXT': {
      const size = textSizeArg(args);
      return { kind: 'TEXT', size };
    }
    case 'CITEXT':
      return { kind: 'TEXT', size: null };
    case 'TINYINT':
      return { kind: 'TINYINT', unsigned: isUnsigned };
    case 'SMALLINT':
      return { kind: 'SMALLINT', unsigned: isUnsigned };
    case 'MEDIUMINT':
      return { kind: 'MEDIUMINT', unsigned: isUnsigned };
    case 'INTEGER':
    case 'INT':
      return { kind: 'INTEGER', unsigned: isUnsigned, length: numericArg(args, 0) };
    case 'BIGINT':
      return { kind: 'BIGINT', unsigned: isUnsigned };
    case 'FLOAT':
      return {
        kind: 'FLOAT',
        precision: numericArg(args, 0),
        scale: numericArg(args, 1),
      };
    case 'REAL':
    case 'DOUBLE':
      return {
        kind: 'DOUBLE',
        precision: numericArg(args, 0),
        scale: numericArg(args, 1),
      };
    case 'DECIMAL':
    case 'NUMERIC':
      return {
        kind: 'DECIMAL',
        precision: numericArg(args, 0),
        scale: numericArg(args, 1),
      };
    case 'BOOLEAN':
      return { kind: 'BOOLEAN' };
    case 'DATE':
      return { kind: 'DATE', precision: numericArg(args, 0) };
    case 'DATEONLY':
      return { kind: 'DATEONLY' };
    case 'TIME':
      return { kind: 'TIME' };
    case 'NOW':
      // DataTypes.NOW used as a default value, not a column type. Fall through.
      return { kind: 'DATE', precision: null };
    case 'JSON':
      return { kind: 'JSON' };
    case 'JSONB':
      return { kind: 'JSONB' };
    case 'UUID':
      return { kind: 'UUID' };
    case 'UUIDV4':
    case 'UUIDV1':
      return { kind: 'UUIDV4' };
    case 'ENUM':
      return { kind: 'ENUM', values: enumValues(args) };
    case 'BLOB':
      return { kind: 'BLOB', size: textSizeArg(args) };
    case 'ARRAY': {
      const first = args[0];
      const inner =
        first && isExpression(first) ? normalizeDataType(first) : { kind: 'UNKNOWN' as const, raw: 'ARRAY<?>' };
      return { kind: 'ARRAY', inner };
    }
    case 'VIRTUAL':
      return { kind: 'VIRTUAL' };
    case 'GEOMETRY':
    case 'GEOGRAPHY':
      return { kind: 'GEOMETRY' };
    default:
      return { kind: 'UNKNOWN', raw: tail };
  }
}

function numericArg(args: ReadonlyArray<t.Node>, idx: number): number | null {
  const node = args[idx];
  if (!node) return null;
  if (node.type === 'NumericLiteral') return node.value;
  if (node.type === 'UnaryExpression' && node.operator === '-' && node.argument.type === 'NumericLiteral') {
    return -node.argument.value;
  }
  return null;
}

function textSizeArg(args: ReadonlyArray<t.Node>): 'TINY' | 'MEDIUM' | 'LONG' | null {
  const node = args[0];
  if (!node) return null;
  if (node.type === 'StringLiteral') {
    const v = node.value.toUpperCase();
    if (v === 'TINY' || v === 'MEDIUM' || v === 'LONG') return v;
  }
  if (node.type === 'ObjectExpression') {
    for (const prop of node.properties) {
      if (
        prop.type === 'ObjectProperty' &&
        prop.key.type === 'Identifier' &&
        prop.key.name === 'length' &&
        prop.value.type === 'StringLiteral'
      ) {
        const v = prop.value.value.toUpperCase();
        if (v === 'TINY' || v === 'MEDIUM' || v === 'LONG') return v;
      }
    }
  }
  return null;
}

function enumValues(args: ReadonlyArray<t.Node>): string[] {
  // Two call forms: ENUM('a','b','c') and ENUM({ values: [...] })
  if (args.length === 1 && args[0]?.type === 'ObjectExpression') {
    const obj = args[0];
    for (const prop of obj.properties) {
      if (
        prop.type === 'ObjectProperty' &&
        prop.key.type === 'Identifier' &&
        prop.key.name === 'values' &&
        prop.value.type === 'ArrayExpression'
      ) {
        return collectStringArray(prop.value.elements);
      }
    }
    return [];
  }
  return collectStringArray(args as Array<t.Node | null>);
}

function collectStringArray(elements: ReadonlyArray<t.Node | null>): string[] {
  const out: string[] = [];
  for (const el of elements) {
    if (el && el.type === 'StringLiteral') out.push(el.value);
  }
  return out;
}

function isExpression(node: t.Node): node is t.Expression {
  // Cheap structural guard; @babel/types' isExpression is heavier and we don't need full validation.
  return (
    node.type === 'CallExpression' ||
    node.type === 'MemberExpression' ||
    node.type === 'Identifier' ||
    node.type === 'StringLiteral'
  );
}

function unknown(node: t.Node): NormalizedDataType {
  return { kind: 'UNKNOWN', raw: nodeShortLabel(node) };
}

function nodeShortLabel(node: t.Node): string {
  // Hint at the shape that didn't normalize, without dumping the whole AST.
  return node.type;
}

// --- String-literal type form ('STRING(100)', 'INTEGER UNSIGNED') ---
// This handles models that pass raw SQL-ish strings instead of DataTypes.
export function parseStringLiteralType(raw: string): NormalizedDataType {
  const upper = raw.trim().toUpperCase();
  const callMatch = upper.match(/^([A-Z_]+)(?:\(([^)]*)\))?(?:\s+([A-Z]+))?$/);
  if (!callMatch) return { kind: 'UNKNOWN', raw };
  const [, name, argsRaw, modifierRaw] = callMatch;
  const argParts = argsRaw ? argsRaw.split(',').map((s) => s.trim()) : [];
  const numArgs = argParts.map((p) => (/^-?\d+$/.test(p) ? Number(p) : null));
  const modifier = modifierRaw ?? '';
  const isUnsigned = modifier === 'UNSIGNED';

  switch (name) {
    case 'VARCHAR':
    case 'STRING':
      return { kind: 'STRING', length: numArgs[0] ?? 255 };
    case 'CHAR':
      return { kind: 'CHAR', length: numArgs[0] ?? 255 };
    case 'TEXT':
      return { kind: 'TEXT', size: null };
    case 'INT':
    case 'INTEGER':
      return { kind: 'INTEGER', unsigned: isUnsigned, length: numArgs[0] ?? null };
    case 'BIGINT':
      return { kind: 'BIGINT', unsigned: isUnsigned };
    case 'TINYINT':
      return { kind: 'TINYINT', unsigned: isUnsigned };
    case 'SMALLINT':
      return { kind: 'SMALLINT', unsigned: isUnsigned };
    case 'DECIMAL':
    case 'NUMERIC':
      return { kind: 'DECIMAL', precision: numArgs[0] ?? null, scale: numArgs[1] ?? null };
    case 'FLOAT':
      return { kind: 'FLOAT', precision: numArgs[0] ?? null, scale: numArgs[1] ?? null };
    case 'DOUBLE':
      return { kind: 'DOUBLE', precision: numArgs[0] ?? null, scale: numArgs[1] ?? null };
    case 'BOOLEAN':
    case 'BOOL':
      return { kind: 'BOOLEAN' };
    case 'DATE':
    case 'DATETIME':
    case 'TIMESTAMP':
      return { kind: 'DATE', precision: null };
    case 'JSON':
      return { kind: 'JSON' };
    case 'JSONB':
      return { kind: 'JSONB' };
    case 'UUID':
      return { kind: 'UUID' };
    default:
      return { kind: 'UNKNOWN', raw };
  }
}

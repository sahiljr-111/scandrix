import type * as t from '@babel/types';
import type { ParsedColumn } from '@scandrix/shared-types';
import { normalizeDataType } from './type-normalizer.js';
import { astSourceSnippet, identifierName, literalValue, stringLiteralValue } from './ast-utils.js';

/**
 * Extracts a ParsedColumn from a Sequelize column attribute definition.
 *
 * Accepts either:
 *   - the DataTypes expression directly (e.g. `name: DataTypes.STRING`)
 *   - the full config object (e.g. `name: { type: DataTypes.STRING, allowNull: false }`)
 */
export function extractColumn(fieldName: string, value: t.Node): ParsedColumn | null {
  const baseline = makeBaseline(fieldName);

  // Shorthand form: `name: DataTypes.STRING`
  if (value.type !== 'ObjectExpression') {
    if (!isExpression(value)) return null;
    const normalized = normalizeDataType(value);
    return {
      ...baseline,
      rawType: astSourceSnippet(value),
      type: normalized,
    };
  }

  // Full object form. Walk known keys.
  let typeExpression: t.Expression | null = null;
  let rawType = 'UNKNOWN';

  for (const prop of value.properties) {
    if (prop.type !== 'ObjectProperty') continue;
    const keyName = identifierName(prop.key);
    if (!keyName) continue;

    switch (keyName) {
      case 'type':
        if (isExpression(prop.value)) {
          typeExpression = prop.value;
          rawType = astSourceSnippet(prop.value);
        }
        break;

      case 'field':
        baseline.columnName = stringLiteralValue(prop.value) ?? baseline.columnName;
        break;

      case 'allowNull':
        baseline.allowNull = readBoolean(prop.value, baseline.allowNull);
        break;

      case 'primaryKey':
        baseline.primaryKey = readBoolean(prop.value, false);
        break;

      case 'autoIncrement':
        baseline.autoIncrement = readBoolean(prop.value, false);
        break;

      case 'unique': {
        if (prop.value.type === 'BooleanLiteral') baseline.unique = prop.value.value;
        else if (prop.value.type === 'StringLiteral') baseline.unique = prop.value.value;
        else baseline.unique = false;
        break;
      }

      case 'defaultValue': {
        const parsed = parseDefaultValue(prop.value);
        baseline.defaultValueRaw = parsed.raw;
        baseline.defaultValueKind = parsed.kind;
        break;
      }

      case 'comment':
        baseline.comment = stringLiteralValue(prop.value);
        break;

      case 'references':
        baseline.references = parseReferences(prop.value);
        break;

      case 'validate':
        baseline.validations = parseValidations(prop.value);
        break;

      default:
        // Unknown attribute — ignored on purpose. Phase 1 stays shallow.
        break;
    }
  }

  if (!typeExpression) return null;
  baseline.rawType = rawType;

  const normalized = normalizeDataType(typeExpression);

  // Sequelize convention: PK columns are implicitly NOT NULL unless explicit.
  if (baseline.primaryKey) {
    baseline.allowNull = false;
  }

  return {
    ...baseline,
    type: normalized,
  };
}

function makeBaseline(fieldName: string): ParsedColumn {
  return {
    fieldName,
    columnName: fieldName,
    rawType: 'UNKNOWN',
    type: { kind: 'UNKNOWN', raw: 'UNKNOWN' },
    allowNull: true,
    primaryKey: false,
    unique: false,
    autoIncrement: false,
    defaultValueRaw: null,
    defaultValueKind: null,
    comment: null,
    references: null,
    validations: [],
  };
}

function readBoolean(node: t.Node, fallback: boolean): boolean {
  if (node.type === 'BooleanLiteral') return node.value;
  return fallback;
}

function parseDefaultValue(node: t.Node): {
  raw: string;
  kind: ParsedColumn['defaultValueKind'];
} {
  // Sequelize.fn('NOW'), DataTypes.NOW, Sequelize.literal('...'), Sequelize.UUIDV4
  if (node.type === 'CallExpression') {
    const callee = node.callee;
    if (callee.type === 'MemberExpression' && callee.property.type === 'Identifier') {
      if (callee.property.name === 'fn') {
        return { raw: astSourceSnippet(node), kind: 'sequelize-fn' };
      }
      if (callee.property.name === 'literal') {
        return { raw: astSourceSnippet(node), kind: 'sequelize-literal' };
      }
    }
  }

  if (node.type === 'MemberExpression' && node.property.type === 'Identifier') {
    const tail = node.property.name.toUpperCase();
    if (tail === 'NOW') return { raw: 'NOW', kind: 'now' };
    if (tail === 'UUIDV4' || tail === 'UUIDV1') return { raw: 'UUIDV4', kind: 'uuidv4' };
  }

  const lit = literalValue(node);
  if (lit !== undefined) {
    return { raw: JSON.stringify(lit), kind: 'literal' };
  }

  return { raw: astSourceSnippet(node), kind: null };
}

function parseReferences(node: t.Node): ParsedColumn['references'] {
  if (node.type !== 'ObjectExpression') return null;
  let model: string | null = null;
  let key: string | null = null;
  for (const prop of node.properties) {
    if (prop.type !== 'ObjectProperty') continue;
    const k = identifierName(prop.key);
    if (k === 'model') model = stringLiteralValue(prop.value);
    if (k === 'key') key = stringLiteralValue(prop.value);
  }
  if (!model) return null;
  return { model, key: key ?? 'id' };
}

function parseValidations(node: t.Node): string[] {
  if (node.type !== 'ObjectExpression') return [];
  const names: string[] = [];
  for (const prop of node.properties) {
    if (prop.type !== 'ObjectProperty') continue;
    const name = identifierName(prop.key);
    if (name) names.push(name);
  }
  return names;
}

function isExpression(node: t.Node): node is t.Expression {
  return (
    node.type === 'CallExpression' ||
    node.type === 'MemberExpression' ||
    node.type === 'Identifier' ||
    node.type === 'StringLiteral' ||
    node.type === 'NumericLiteral' ||
    node.type === 'BooleanLiteral' ||
    node.type === 'ObjectExpression' ||
    node.type === 'ArrayExpression'
  );
}

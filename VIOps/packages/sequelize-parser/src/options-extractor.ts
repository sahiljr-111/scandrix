import type * as t from '@babel/types';
import type { ParsedIndex } from '@scandrix/shared-types';
import { findProperty, identifierName, stringLiteralValue } from './ast-utils.js';

export interface ParsedModelOptions {
  tableName: string | null;
  timestamps: boolean;
  paranoid: boolean;
  underscored: boolean;
  freezeTableName: boolean;
  schemaName: string | null;
  indexes: ParsedIndex[];
}

export function defaultModelOptions(): ParsedModelOptions {
  return {
    tableName: null,
    timestamps: true,
    paranoid: false,
    underscored: false,
    freezeTableName: false,
    schemaName: null,
    indexes: [],
  };
}

/**
 * Extracts model options from a Sequelize options object — the third argument
 * of sequelize.define() or the second argument of Model.init().
 */
export function extractModelOptions(obj: t.ObjectExpression): ParsedModelOptions {
  const opts = defaultModelOptions();

  for (const prop of obj.properties) {
    if (prop.type !== 'ObjectProperty') continue;
    const key = identifierName(prop.key);
    if (!key) continue;

    switch (key) {
      case 'tableName':
        opts.tableName = stringLiteralValue(prop.value);
        break;
      case 'timestamps':
        opts.timestamps = readBool(prop.value, true);
        break;
      case 'paranoid':
        opts.paranoid = readBool(prop.value, false);
        break;
      case 'underscored':
        opts.underscored = readBool(prop.value, false);
        break;
      case 'freezeTableName':
        opts.freezeTableName = readBool(prop.value, false);
        break;
      case 'schema':
        opts.schemaName = stringLiteralValue(prop.value);
        break;
      case 'indexes':
        opts.indexes = parseIndexes(prop.value);
        break;
      default:
        break;
    }
  }

  return opts;
}

function readBool(node: t.Node, fallback: boolean): boolean {
  if (node.type === 'BooleanLiteral') return node.value;
  return fallback;
}

function parseIndexes(node: t.Node): ParsedIndex[] {
  if (node.type !== 'ArrayExpression') return [];
  const indexes: ParsedIndex[] = [];
  for (const element of node.elements) {
    if (!element || element.type !== 'ObjectExpression') continue;
    indexes.push(parseSingleIndex(element));
  }
  return indexes;
}

function parseSingleIndex(obj: t.ObjectExpression): ParsedIndex {
  const idx: ParsedIndex = {
    name: null,
    fields: [],
    unique: false,
    using: null,
    type: null,
  };

  const nameProp = findProperty(obj, 'name');
  if (nameProp) idx.name = stringLiteralValue(nameProp.value);

  const uniqueProp = findProperty(obj, 'unique');
  if (uniqueProp && uniqueProp.value.type === 'BooleanLiteral') {
    idx.unique = uniqueProp.value.value;
  }

  const usingProp = findProperty(obj, 'using');
  if (usingProp) idx.using = stringLiteralValue(usingProp.value);

  const typeProp = findProperty(obj, 'type');
  if (typeProp) idx.type = stringLiteralValue(typeProp.value);

  const fieldsProp = findProperty(obj, 'fields');
  if (fieldsProp && fieldsProp.value.type === 'ArrayExpression') {
    for (const el of fieldsProp.value.elements) {
      if (!el) continue;
      if (el.type === 'StringLiteral') {
        idx.fields.push(el.value);
      } else if (el.type === 'ObjectExpression') {
        // { name: 'col', order: 'DESC', length: 10 }
        const inner = findProperty(el, 'name');
        if (inner) {
          const v = stringLiteralValue(inner.value);
          if (v) idx.fields.push(v);
        }
      }
    }
  }

  return idx;
}

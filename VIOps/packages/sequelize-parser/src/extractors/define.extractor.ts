import type { NodePath } from '@babel/traverse';
import type * as t from '@babel/types';
import type { ParsedColumn, ParsedSequelizeModel, ParserWarning } from '@scandrix/shared-types';
import { identifierName, stringLiteralValue } from '../ast-utils.js';
import { extractColumn } from '../column-extractor.js';
import { defaultModelOptions, extractModelOptions } from '../options-extractor.js';

/**
 * Extracts a model from a `sequelize.define('Name', attributes, options)` call.
 *
 * Accepts these callee shapes:
 *   - sequelize.define(...)
 *   - db.sequelize.define(...)
 *   - <any-identifier>.define(...) where the property name is `define`
 *
 * Returns null when the call is not a Sequelize define-style declaration.
 */
export function extractFromDefineCall(
  path: NodePath<t.CallExpression>,
  filePath: string,
): ParsedSequelizeModel | null {
  const callee = path.node.callee;
  if (callee.type !== 'MemberExpression') return null;
  if (callee.property.type !== 'Identifier' || callee.property.name !== 'define') return null;

  // Heuristic: object name often contains "sequelize" — but it can be aliased.
  // We accept any `.define(string, object[, object])` shape as a candidate.
  const args = path.node.arguments;
  if (args.length < 2) return null;
  const nameArg = args[0];
  const attrsArg = args[1];
  const optsArg = args[2];

  const modelName = nameArg && nameArg.type === 'StringLiteral' ? nameArg.value : null;
  if (!modelName) return null;
  if (!attrsArg || attrsArg.type !== 'ObjectExpression') return null;

  const warnings: ParserWarning[] = [];
  const columns = extractColumns(attrsArg, warnings);

  const opts =
    optsArg && optsArg.type === 'ObjectExpression'
      ? extractModelOptions(optsArg)
      : defaultModelOptions();

  return {
    modelName,
    tableName: opts.tableName ?? modelName,
    filePath,
    definitionStyle: 'DEFINE',
    timestamps: opts.timestamps,
    paranoid: opts.paranoid,
    underscored: opts.underscored,
    freezeTableName: opts.freezeTableName,
    schemaName: opts.schemaName,
    columns,
    indexes: opts.indexes,
    warnings,
  };
}

function extractColumns(attrs: t.ObjectExpression, warnings: ParserWarning[]): ParsedColumn[] {
  const cols: ParsedColumn[] = [];
  for (const prop of attrs.properties) {
    if (prop.type !== 'ObjectProperty') continue;
    const name = (() => {
      const k = identifierName(prop.key);
      if (k) return k;
      return stringLiteralValue(prop.key);
    })();
    if (!name) continue;

    const col = extractColumn(name, prop.value);
    if (col) {
      cols.push(col);
    } else {
      warnings.push({
        code: 'COLUMN_NOT_EXTRACTED',
        message: `Column '${name}' could not be normalized; missing or unrecognized type expression.`,
        ...(prop.loc ? { loc: { line: prop.loc.start.line, column: prop.loc.start.column } } : {}),
      });
    }
  }
  return cols;
}

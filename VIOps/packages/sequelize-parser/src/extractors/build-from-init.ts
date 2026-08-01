import type * as t from '@babel/types';
import type { ParsedColumn, ParsedSequelizeModel, ParserWarning, SequelizeDefinitionStyle } from '@scandrix/shared-types';
import { identifierName, stringLiteralValue } from '../ast-utils.js';
import { extractColumn } from '../column-extractor.js';
import { defaultModelOptions, extractModelOptions } from '../options-extractor.js';

export interface BuildFromInitArgs {
  className: string;
  filePath: string;
  attrsArg: t.Node | undefined;
  optsArg: t.Node | undefined;
  definitionStyle: SequelizeDefinitionStyle;
}

/**
 * Shared core: given the two arguments to a Model.init(attrs, options) call
 * (whether that call lives inside the class as `static init(...)`, or at
 * module scope as `ClassName.init(...)`), produce a normalized model.
 */
export function buildModelFromInitArgs(args: BuildFromInitArgs): ParsedSequelizeModel | null {
  const { className, filePath, attrsArg, optsArg, definitionStyle } = args;

  if (!attrsArg || attrsArg.type !== 'ObjectExpression') return null;

  const warnings: ParserWarning[] = [];
  const columns: ParsedColumn[] = [];
  for (const prop of attrsArg.properties) {
    if (prop.type !== 'ObjectProperty') continue;
    const name = identifierName(prop.key) ?? stringLiteralValue(prop.key);
    if (!name) continue;
    const col = extractColumn(name, prop.value);
    if (col) {
      columns.push(col);
    } else {
      warnings.push({
        code: 'COLUMN_NOT_EXTRACTED',
        message: `Column '${name}' could not be normalized.`,
        ...(prop.loc ? { loc: { line: prop.loc.start.line, column: prop.loc.start.column } } : {}),
      });
    }
  }

  const opts =
    optsArg && optsArg.type === 'ObjectExpression'
      ? extractModelOptions(optsArg)
      : defaultModelOptions();

  const modelName =
    optsArg && optsArg.type === 'ObjectExpression' ? readModelName(optsArg) ?? className : className;

  if (optsArg && optsArg.type !== 'ObjectExpression') {
    warnings.push({
      code: 'OPTIONS_NOT_LITERAL',
      message: 'Options argument to init() is not an object literal; defaults assumed.',
    });
  }

  return {
    modelName,
    tableName: opts.tableName ?? modelName,
    filePath,
    definitionStyle,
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

function readModelName(opts: t.ObjectExpression): string | null {
  for (const prop of opts.properties) {
    if (
      prop.type === 'ObjectProperty' &&
      prop.key.type === 'Identifier' &&
      prop.key.name === 'modelName'
    ) {
      const v = stringLiteralValue(prop.value);
      // Some codebases include trailing whitespace in modelName (e.g. "User ").
      return v?.trim() ?? null;
    }
  }
  return null;
}

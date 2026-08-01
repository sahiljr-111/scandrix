import type * as t from '@babel/types';
import type { ParsedSequelizeModel } from '@scandrix/shared-types';
import { findProperty, stringLiteralValue } from '../ast-utils.js';

/**
 * Phase-1 shallow detection of sequelize-typescript decorator models:
 *
 *   @Table({ tableName: 'users' })
 *   class User extends Model { ... }
 *
 * We capture the model name + table name + options. Full column extraction
 * from @Column decorators is deferred to a later phase — those columns
 * require resolving TypeScript types, which warrants a dedicated path.
 */
export function detectDecoratorModel(
  node: t.ClassDeclaration | t.ClassExpression,
  filePath: string,
): ParsedSequelizeModel | null {
  const decorators = node.decorators ?? [];
  const tableDecorator = decorators.find((d) => decoratorName(d) === 'Table');
  if (!tableDecorator) return null;

  const className = node.id?.name;
  if (!className) return null;

  let tableName = className;
  let timestamps = true;
  let paranoid = false;
  let underscored = false;
  let freezeTableName = false;
  let schemaName: string | null = null;

  const optsArg = tableDecorator.expression.type === 'CallExpression'
    ? tableDecorator.expression.arguments[0]
    : null;

  if (optsArg && optsArg.type === 'ObjectExpression') {
    const tableProp = findProperty(optsArg, 'tableName');
    if (tableProp) tableName = stringLiteralValue(tableProp.value) ?? className;
    const schemaProp = findProperty(optsArg, 'schema');
    if (schemaProp) schemaName = stringLiteralValue(schemaProp.value);
    timestamps = boolField(optsArg, 'timestamps', true);
    paranoid = boolField(optsArg, 'paranoid', false);
    underscored = boolField(optsArg, 'underscored', false);
    freezeTableName = boolField(optsArg, 'freezeTableName', false);
  }

  return {
    modelName: className,
    tableName,
    filePath,
    definitionStyle: 'DECORATOR',
    timestamps,
    paranoid,
    underscored,
    freezeTableName,
    schemaName,
    columns: [],
    indexes: [],
    warnings: [
      {
        code: 'DECORATOR_SHALLOW_PARSE',
        message:
          'sequelize-typescript decorator model detected; @Column extraction is deferred to a later phase.',
      },
    ],
  };
}

function decoratorName(d: t.Decorator): string | null {
  const expr = d.expression;
  if (expr.type === 'Identifier') return expr.name;
  if (expr.type === 'CallExpression') {
    if (expr.callee.type === 'Identifier') return expr.callee.name;
  }
  return null;
}

function boolField(obj: t.ObjectExpression, key: string, fallback: boolean): boolean {
  const prop = findProperty(obj, key);
  if (!prop) return fallback;
  if (prop.value.type === 'BooleanLiteral') return prop.value.value;
  return fallback;
}


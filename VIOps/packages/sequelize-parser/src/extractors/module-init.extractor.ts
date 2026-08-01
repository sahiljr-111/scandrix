import type { NodePath } from '@babel/traverse';
import type * as t from '@babel/types';
import type { ParsedSequelizeModel } from '@scandrix/shared-types';
import { buildModelFromInitArgs } from './build-from-init.js';

/**
 * Extracts a model from the **module-scope** init pattern, the most common
 * Sequelize 6 style in real codebases:
 *
 *   class User extends Model { /* no static init in here *\/ }
 *
 *   User.init({ id: { ... }, name: { ... } }, {
 *     sequelize: db,
 *     modelName: 'User',
 *     tableName: 'users',
 *   });
 *
 *   export default User;
 *
 * The caller (parser.ts) passes a `modelClassNames` set containing every class
 * in this file that extends Model. We only accept `Identifier.init(...)` calls
 * whose identifier is in that set — anything else (e.g. `someUtil.init(...)`)
 * is ignored.
 */
export function extractFromModuleScopeInit(
  path: NodePath<t.CallExpression>,
  filePath: string,
  modelClassNames: Set<string>,
): ParsedSequelizeModel | null {
  const callee = path.node.callee;
  if (callee.type !== 'MemberExpression') return null;
  if (callee.property.type !== 'Identifier' || callee.property.name !== 'init') return null;
  if (callee.object.type !== 'Identifier') return null;

  const className = callee.object.name;
  if (!modelClassNames.has(className)) return null;

  // Skip if this call is nested inside a class body — that's the static-init
  // path handled by class-init.extractor.
  if (isInsideClassBody(path)) return null;

  return buildModelFromInitArgs({
    className,
    filePath,
    attrsArg: path.node.arguments[0],
    optsArg: path.node.arguments[1],
    definitionStyle: 'CLASS_INIT',
  });
}

function isInsideClassBody(path: NodePath<t.CallExpression>): boolean {
  let cur: NodePath | null = path.parentPath;
  while (cur) {
    if (cur.isClassBody() || cur.isClassMethod() || cur.isClassPrivateMethod()) {
      return true;
    }
    cur = cur.parentPath;
  }
  return false;
}

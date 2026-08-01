import type { NodePath } from '@babel/traverse';
import type * as t from '@babel/types';
import type { ParsedSequelizeModel } from '@scandrix/shared-types';
import { buildModelFromInitArgs } from './build-from-init.js';

/**
 * Extracts a model from a class that has the init call INSIDE the class body:
 *
 *   class User extends Model {
 *     static init(sequelize, DataTypes) {
 *       return super.init({ ... }, { sequelize, modelName: 'User', tableName: 'users' });
 *     }
 *   }
 *
 * For the more common module-scope pattern where `User.init(...)` is called
 * OUTSIDE the class, see module-init.extractor.
 */
export function extractFromClassInit(
  path: NodePath<t.ClassDeclaration>,
  filePath: string,
): ParsedSequelizeModel | null {
  const className = path.node.id?.name;
  if (!className) return null;
  if (!extendsModel(path.node.superClass)) return null;

  const initCall = findInsideClassInitCall(path);
  if (!initCall) return null;

  return buildModelFromInitArgs({
    className,
    filePath,
    attrsArg: initCall.arguments[0],
    optsArg: initCall.arguments[1],
    definitionStyle: 'CLASS_INIT',
  });
}

export function extendsModel(superClass: t.Class['superClass']): boolean {
  if (!superClass) return false;
  if (superClass.type === 'Identifier') {
    return superClass.name === 'Model';
  }
  if (superClass.type === 'MemberExpression' && superClass.property.type === 'Identifier') {
    return superClass.property.name === 'Model';
  }
  return false;
}

function findInsideClassInitCall(classPath: NodePath<t.ClassDeclaration>): t.CallExpression | null {
  let found: t.CallExpression | null = null;
  classPath.traverse({
    CallExpression(p) {
      if (found) return;
      const callee = p.node.callee;
      if (callee.type !== 'MemberExpression') return;
      if (callee.property.type !== 'Identifier' || callee.property.name !== 'init') return;

      // super.init(...)
      if (callee.object.type === 'Super') {
        found = p.node;
        return;
      }

      // ClassName.init(...) where ClassName matches the enclosing class
      if (
        callee.object.type === 'Identifier' &&
        classPath.node.id &&
        callee.object.name === classPath.node.id.name
      ) {
        found = p.node;
      }
    },
  });
  return found;
}

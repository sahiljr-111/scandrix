import generate from '@babel/generator';
import type * as t from '@babel/types';
import type { NodePath } from '@babel/traverse';

const generateFn = (
  (generate as unknown as { default?: typeof generate }).default ?? generate
) as typeof generate;

/**
 * Pretty-printed single-line snippet of an AST node. Used for human-readable
 * "what code triggered this finding" context. Length-capped.
 */
export function snippetOf(node: t.Node | null | undefined, max = 200): string | null {
  if (!node) return null;
  try {
    const code = generateFn(node, { concise: true, comments: false }).code;
    return code.length > max ? `${code.substring(0, max - 1)}…` : code;
  } catch {
    return null;
  }
}

/**
 * Walks the left side of `<x>.<method>(args)` and returns
 *   - methodName: the property name
 *   - receiverName: best human label for the receiver (e.g. model name)
 *   - receiverChain: dot-joined path (e.g. "db.User", "sequelize")
 */
export function readMethodCall(node: t.CallExpression): {
  methodName: string;
  receiverName: string | null;
  receiverChain: string;
} | null {
  if (node.callee.type !== 'MemberExpression') return null;
  if (node.callee.property.type !== 'Identifier') return null;
  const methodName = node.callee.property.name;

  const chainParts: string[] = [];
  let cur: t.Node = node.callee.object;
  while (cur.type === 'MemberExpression') {
    if (cur.property.type !== 'Identifier') return { methodName, receiverName: null, receiverChain: '<dynamic>' };
    chainParts.unshift(cur.property.name);
    cur = cur.object;
  }
  if (cur.type === 'Identifier') chainParts.unshift(cur.name);
  else if (cur.type === 'ThisExpression') chainParts.unshift('this');
  else if (cur.type === 'CallExpression') chainParts.unshift('<call>');

  // The receiverName heuristic: last segment that "looks like a model" (Pascal-cased)
  // or simply the last segment.
  const last = chainParts.length > 0 ? chainParts[chainParts.length - 1]! : null;
  const pascalCased = chainParts
    .slice()
    .reverse()
    .find((p) => /^[A-Z]/.test(p));

  return {
    methodName,
    receiverName: pascalCased ?? last,
    receiverChain: chainParts.join('.') || '<dynamic>',
  };
}

/**
 * Resolves a static string from a literal or single-quasi template literal.
 * Returns null for anything dynamic.
 */
export function staticString(node: t.Node): string | null {
  if (node.type === 'StringLiteral') return node.value;
  if (
    node.type === 'TemplateLiteral' &&
    node.expressions.length === 0 &&
    node.quasis.length === 1
  ) {
    return node.quasis[0]!.value.cooked ?? null;
  }
  return null;
}

/**
 * Returns the .loc { line, column } anchor of a node, or zeros if unavailable.
 */
export function locOf(node: t.Node | null | undefined): { line: number; column: number | null } {
  if (!node || !node.loc) return { line: 0, column: null };
  return { line: node.loc.start.line, column: node.loc.start.column };
}

/**
 * Finds the nearest enclosing iteration node (for / for-of / for-in / while
 * / .forEach / .map / .filter / .reduce). Used for N+1 detection.
 */
export function nearestIterationContext(path: NodePath): NodePath | null {
  let cur: NodePath | null = path.parentPath;
  while (cur) {
    if (
      cur.isForStatement() ||
      cur.isForOfStatement() ||
      cur.isForInStatement() ||
      cur.isWhileStatement() ||
      cur.isDoWhileStatement()
    ) {
      return cur;
    }
    if (cur.isCallExpression()) {
      const callee = cur.node.callee;
      if (callee.type === 'MemberExpression' && callee.property.type === 'Identifier') {
        if (['forEach', 'map', 'filter', 'reduce', 'flatMap'].includes(callee.property.name)) {
          return cur;
        }
      }
    }
    cur = cur.parentPath;
  }
  return null;
}

/**
 * Returns the object literal property whose key matches `name`, or null.
 */
export function findObjectProperty(
  obj: t.ObjectExpression,
  name: string,
): t.ObjectProperty | null {
  for (const prop of obj.properties) {
    if (prop.type !== 'ObjectProperty') continue;
    const key = prop.key;
    if (key.type === 'Identifier' && key.name === name) return prop;
    if (key.type === 'StringLiteral' && key.value === name) return prop;
  }
  return null;
}

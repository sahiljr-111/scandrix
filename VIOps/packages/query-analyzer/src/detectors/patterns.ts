import _traverse, { type NodePath } from '@babel/traverse';
import type { File } from '@babel/types';
import type * as t from '@babel/types';
import { locOf, nearestIterationContext, readMethodCall, snippetOf } from '../ast-helpers.js';
import type { QueryFindingOutput } from '../analyzer.js';
import type { SchemaRegistry } from '../schema-registry.js';

const traverse = (
  (_traverse as unknown as { default?: typeof _traverse }).default ?? _traverse
) as typeof _traverse;

const SEQUELIZE_QUERY_METHODS = new Set([
  'findAll',
  'findOne',
  'findByPk',
  'findAndCountAll',
  'findOrCreate',
  'count',
  'sum',
  'min',
  'max',
  'create',
  'update',
  'destroy',
  'upsert',
  'increment',
  'decrement',
  'bulkCreate',
  'bulkUpdate',
  'bulkDestroy',
  'query',
  'execute',
]);

/**
 * Walks the AST once collecting findings that need broader context than a
 * single CallExpression visitor can see:
 *   - N+1: awaited query inside a loop / .forEach / .map
 *   - TRANSACTION_MISUSE: sequelize.transaction(...) used without await or
 *     without try/catch
 */
export function collectPatternFindings(
  ast: File,
  source: string,
  filePath: string,
  schema: SchemaRegistry,
): QueryFindingOutput[] {
  void source;
  const findings: QueryFindingOutput[] = [];

  traverse(ast, {
    AwaitExpression(path) {
      const inner = path.node.argument;
      if (inner.type !== 'CallExpression') return;
      const call = readMethodCall(inner);
      if (!call || !SEQUELIZE_QUERY_METHODS.has(call.methodName)) return;
      if (!schema.isKnownModelReceiver(call)) return;

      const iterationContext = nearestIterationContext(path);
      if (!iterationContext) return;

      const { line, column } = locOf(inner);
      findings.push({
        severity: 'HIGH',
        category: 'N_PLUS_ONE',
        filePath,
        lineNumber: line,
        columnNumber: column,
        methodName: call.methodName,
        receiverName: call.receiverName,
        snippet: snippetOf(inner),
        sqlText: null,
        message:
          `Awaited ${call.receiverName ?? 'Model'}.${call.methodName}() inside a loop / iterator. ` +
          `This is the canonical N+1 query pattern — every iteration issues a separate round-trip.`,
        recommendation:
          `Batch the call outside the loop using a single query with WHERE id IN (...), or use ` +
          `Sequelize 'include' to eager-load the relation. For very large batches, chunk with LIMIT.`,
      });
    },

    CallExpression(path) {
      const call = readMethodCall(path.node);
      if (!call || call.methodName !== 'transaction') return;
      // Heuristic: the receiver chain ends in something Sequelize-y. We accept
      // any identifier that looks like 'sequelize' or 'db' etc; false positives
      // are acceptable here because transaction misuse is widespread.
      if (
        !/sequelize/i.test(call.receiverChain) &&
        !/^db(\.|$)/i.test(call.receiverChain) &&
        call.receiverChain !== 'sequelize'
      ) {
        return;
      }
      detectTransactionMisuse(path, filePath, findings);
    },
  });

  return findings;
}

function detectTransactionMisuse(
  path: NodePath<t.CallExpression>,
  filePath: string,
  findings: QueryFindingOutput[],
): void {
  const { line, column } = locOf(path.node);
  const baseline = {
    filePath,
    lineNumber: line,
    columnNumber: column,
    methodName: 'transaction',
    receiverName: null,
    snippet: snippetOf(path.node),
    sqlText: null,
  } as const;

  // Case 1: `sequelize.transaction(async (t) => { ... })` is the managed form.
  // The first arg is a function. We require try/catch inside, or a `.catch()`
  // chained on the call — otherwise rollback may not happen on throw.
  const firstArg = path.node.arguments[0];
  if (firstArg && (firstArg.type === 'ArrowFunctionExpression' || firstArg.type === 'FunctionExpression')) {
    const hasTryCatch = bodyHasTryCatch(firstArg);
    const hasChainedCatch = isFollowedByCatch(path);
    if (!hasTryCatch && !hasChainedCatch) {
      findings.push({
        ...baseline,
        severity: 'MEDIUM',
        category: 'TRANSACTION_MISUSE',
        message:
          `Managed transaction has no try/catch in its callback and no .catch() on the promise. ` +
          `An exception inside will reject without explicit handling — and may leave the caller ` +
          `unaware that a rollback occurred.`,
        recommendation:
          `Either wrap the work in try/catch with explicit await t.rollback() on error, or ` +
          `attach .catch() on the returned promise with logging + alerting.`,
      });
    }
    return;
  }

  // Case 2: `const t = sequelize.transaction()` (zero-arg) — the unmanaged form.
  // Common misuse: forgetting commit/rollback. We do a shallow scan of the
  // enclosing function for matching .commit/.rollback calls; if none found,
  // emit a finding.
  if (path.node.arguments.length === 0 || (firstArg && firstArg.type === 'ObjectExpression')) {
    const fn = path.getFunctionParent();
    if (fn) {
      const { commitCount, rollbackCount } = scanForCommitRollback(fn);
      if (commitCount === 0 || rollbackCount === 0) {
        findings.push({
          ...baseline,
          severity: 'MEDIUM',
          category: 'TRANSACTION_MISUSE',
          message:
            `Unmanaged transaction without paired commit/rollback in the enclosing function ` +
            `(commit: ${commitCount}, rollback: ${rollbackCount}). Connections may leak.`,
          recommendation:
            `Use the managed form sequelize.transaction(async (t) => { ... }) instead — it ` +
            `auto-commits on resolve and rolls back on throw. Reserve the unmanaged form for ` +
            `cases that genuinely need manual control.`,
        });
      }
    }
  }
}

function bodyHasTryCatch(fn: t.ArrowFunctionExpression | t.FunctionExpression): boolean {
  const body = fn.body;
  if (body.type !== 'BlockStatement') return false;
  let found = false;
  for (const stmt of body.body) {
    if (stmt.type === 'TryStatement') {
      found = true;
      break;
    }
  }
  return found;
}

function isFollowedByCatch(path: NodePath<t.CallExpression>): boolean {
  // `sequelize.transaction(...).catch(handler)` — when the parent of this
  // CallExpression is a MemberExpression whose property is `catch`.
  const parent = path.parentPath;
  if (!parent) return false;
  if (
    parent.isMemberExpression() &&
    parent.node.property.type === 'Identifier' &&
    parent.node.property.name === 'catch'
  ) {
    return true;
  }
  return false;
}

function scanForCommitRollback(fn: NodePath): { commitCount: number; rollbackCount: number } {
  let commitCount = 0;
  let rollbackCount = 0;
  fn.traverse({
    CallExpression(p) {
      const callee = p.node.callee;
      if (callee.type !== 'MemberExpression' || callee.property.type !== 'Identifier') return;
      if (callee.property.name === 'commit') commitCount++;
      else if (callee.property.name === 'rollback') rollbackCount++;
    },
  });
  return { commitCount, rollbackCount };
}

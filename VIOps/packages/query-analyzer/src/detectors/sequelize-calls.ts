import type { NodePath } from '@babel/traverse';
import type * as t from '@babel/types';
import { findObjectProperty, locOf, readMethodCall, snippetOf } from '../ast-helpers.js';
import type { QueryFindingOutput } from '../analyzer.js';
import type { SchemaRegistry } from '../schema-registry.js';

/** Sequelize methods that return rows or count them. */
const READ_METHODS = new Set([
  'findAll',
  'findOne',
  'findByPk',
  'findAndCountAll',
  'findOrCreate',
  'findCreateFind',
  'count',
  'sum',
  'min',
  'max',
  'scope',
]);

/** Sequelize methods that mutate or remove rows. */
const WRITE_METHODS = new Set([
  'update',
  'destroy',
  'bulkUpdate',
  'bulkDestroy',
  'increment',
  'decrement',
  'upsert',
]);

const ALL_METHODS = new Set<string>([...READ_METHODS, ...WRITE_METHODS]);

/**
 * Inspects `<Receiver>.<method>(...)` calls for Sequelize-style misuse.
 * Returns findings; returns [] when the call doesn't look like Sequelize.
 */
export function inspectSequelizeCall(
  path: NodePath<t.CallExpression>,
  source: string,
  filePath: string,
  schema: SchemaRegistry,
): QueryFindingOutput[] {
  void source;
  const call = readMethodCall(path.node);
  if (!call) return [];
  if (!ALL_METHODS.has(call.methodName)) return [];

  // Only flag calls on recognized application models (same entities as drift).
  if (!schema.isKnownModelReceiver(call)) return [];

  // Heuristic: filter out obvious non-Sequelize array calls (.map etc. share
  // a few names with Sequelize like `count`, but ALL_METHODS only includes
  // `count` not `map`/`filter`/`reduce`).
  // Plus: skip if receiver is a literal array or "Array".
  if (call.receiverName === 'Array' || call.receiverChain === '<dynamic>') return [];

  const out: QueryFindingOutput[] = [];
  const args = path.node.arguments;
  const isWrite = WRITE_METHODS.has(call.methodName);
  const optsArg = pickOptionsArg(call.methodName, args);
  const opts = optsArg && optsArg.type === 'ObjectExpression' ? optsArg : null;

  const { line, column } = locOf(path.node);
  const baseline = {
    filePath,
    lineNumber: line,
    columnNumber: column,
    methodName: call.methodName,
    receiverName: call.receiverName,
    snippet: snippetOf(path.node),
    sqlText: null,
  } as const;

  // --- MISSING_WHERE / DESTRUCTIVE_MISSING_WHERE ---
  if (isWrite) {
    if (!opts || !findObjectProperty(opts, 'where')) {
      out.push({
        ...baseline,
        severity: 'CRITICAL',
        category: 'DESTRUCTIVE_MISSING_WHERE',
        message:
          `${call.receiverName ?? 'Model'}.${call.methodName}() called without a where clause — ` +
          `this affects every row in the table.`,
        recommendation:
          `Add a { where: { ... } } scope. If you intend a full-table operation, ` +
          `use ${call.methodName === 'destroy' ? '{ truncate: true }' : 'an explicit migration'} ` +
          `with a code-review checkpoint.`,
      });
    } else {
      // where: {} — empty object also matches every row.
      const whereProp = findObjectProperty(opts, 'where');
      if (
        whereProp &&
        whereProp.value.type === 'ObjectExpression' &&
        whereProp.value.properties.length === 0
      ) {
        out.push({
          ...baseline,
          severity: 'CRITICAL',
          category: 'DESTRUCTIVE_MISSING_WHERE',
          message:
            `${call.receiverName ?? 'Model'}.${call.methodName}() called with where: {} — ` +
            `an empty filter matches every row.`,
          recommendation:
            `Provide actual predicates inside the where clause, or remove the operation.`,
        });
      }
    }
  }

  // --- SELECT_STAR (no attributes:) ---
  if (READ_METHODS.has(call.methodName) && call.methodName !== 'count' && call.methodName !== 'sum') {
    if (!opts || !findObjectProperty(opts, 'attributes')) {
      out.push({
        ...baseline,
        severity: 'LOW',
        category: 'SELECT_STAR',
        message:
          `${call.receiverName ?? 'Model'}.${call.methodName}() does not specify attributes — ` +
          `every column will be fetched.`,
        recommendation:
          `Add an attributes: ['col1', 'col2'] list so only what's needed crosses the wire. ` +
          `On wide tables this can be a 5–50× payload reduction.`,
      });
    }
  }

  // --- MISSING_LIMIT (findAll-style only) ---
  if (call.methodName === 'findAll' || call.methodName === 'findAndCountAll') {
    if (!opts || !findObjectProperty(opts, 'limit')) {
      out.push({
        ...baseline,
        severity: 'MEDIUM',
        category: 'MISSING_LIMIT',
        message:
          `${call.receiverName ?? 'Model'}.${call.methodName}() has no limit — ` +
          `it will load the entire result set into memory.`,
        recommendation:
          `Add a limit (or page/pageSize via Sequelize pagination) — on a large table ` +
          `this query can OOM the process and saturate the DB.`,
      });
    }
  }

  // --- OFFSET_PAGINATION ---
  if (opts) {
    const offsetProp = findObjectProperty(opts, 'offset');
    if (offsetProp) {
      out.push({
        ...baseline,
        severity: 'LOW',
        category: 'OFFSET_PAGINATION',
        message:
          `${call.receiverName ?? 'Model'}.${call.methodName}() uses OFFSET-based pagination. ` +
          `On large tables, OFFSET N forces the DB to scan and discard N rows.`,
        recommendation:
          `Switch to cursor pagination (WHERE id > :lastId LIMIT N), or keep OFFSET only ` +
          `for tables small enough to fit in buffer pool comfortably.`,
      });
    }
  }

  // --- LIKE_LEADING_WILDCARD inside where: { col: { [Op.like]: '%foo%' } } ---
  if (opts) {
    const whereProp = findObjectProperty(opts, 'where');
    if (whereProp && whereProp.value.type === 'ObjectExpression') {
      for (const pattern of findLeadingWildcardLikes(whereProp.value)) {
        out.push({
          ...baseline,
          severity: 'MEDIUM',
          category: 'LIKE_LEADING_WILDCARD',
          message:
            `LIKE pattern '${pattern}' starts with '%' — this prevents index usage and ` +
            `forces a full scan on large tables.`,
          recommendation:
            `Prefer prefix LIKE ('foo%') so an index can be used. If full-text search is ` +
            `truly required, move to a dedicated index (FULLTEXT or external search engine).`,
        });
      }
    }
  }

  return out;
}

/**
 * Sequelize methods take their options argument in different positions:
 *   findAll(options)        → 0
 *   findByPk(id, options)   → 1
 *   update(values, options) → 1
 *   destroy(options)        → 0
 */
function pickOptionsArg(method: string, args: ReadonlyArray<t.Node>): t.Node | undefined {
  switch (method) {
    case 'update':
    case 'increment':
    case 'decrement':
    case 'upsert':
    case 'findByPk':
    case 'findOrCreate':
    case 'findCreateFind':
    case 'bulkCreate':
    case 'bulkUpdate':
      return args[1];
    default:
      return args[0];
  }
}

function findLeadingWildcardLikes(obj: t.ObjectExpression): string[] {
  const out: string[] = [];
  visit(obj);
  return out;

  function visit(node: t.Node | null | undefined): void {
    if (!node) return;
    if (node.type === 'ObjectExpression') {
      for (const prop of node.properties) {
        if (prop.type !== 'ObjectProperty') continue;
        // Detect [Op.like] or [Op.iLike] keys (computed properties).
        if (prop.computed && prop.key.type === 'MemberExpression') {
          const right = prop.key.property;
          if (right.type === 'Identifier' && /^(i?like)$/i.test(right.name)) {
            if (prop.value.type === 'StringLiteral' && prop.value.value.startsWith('%')) {
              out.push(prop.value.value);
            }
          }
        }
        visit(prop.value);
      }
    } else if (node.type === 'ArrayExpression') {
      for (const el of node.elements) if (el) visit(el);
    }
  }
}

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import fg from 'fast-glob';
import { parse as babelParse } from '@babel/parser';
import _traverse, { type NodePath } from '@babel/traverse';
import type { File } from '@babel/types';
import type * as t from '@babel/types';
import { Parser } from 'node-sql-parser';
import type { QueryColumnReference } from '@scandrix/shared-types';

const traverse = (
  (_traverse as unknown as { default?: typeof _traverse }).default ?? _traverse
) as typeof _traverse;

const sqlParser = new Parser();

const FILE_GLOB = '**/*.{js,ts,mjs,cjs,jsx,tsx}';
const IGNORE = [
  '**/node_modules/**',
  '**/dist/**',
  '**/build/**',
  '**/.next/**',
  '**/.turbo/**',
  '**/coverage/**',
  '**/.git/**',
  '**/.cache/**',
  '**/out/**',
  '**/*.d.ts',
  '**/*.test.{js,ts,mjs,cjs,jsx,tsx}',
  '**/*.spec.{js,ts,mjs,cjs,jsx,tsx}',
  '**/__tests__/**',
  '**/__mocks__/**',
  '**/migrations/**',
  '**/seeders/**',
];

const SEQ_READ_METHODS = new Set([
  'findAll',
  'findOne',
  'findByPk',
  'findAndCountAll',
  'count',
  'sum',
  'min',
  'max',
]);
const SEQ_WRITE_METHODS = new Set(['update', 'destroy', 'increment', 'decrement']);
const SEQ_ALL = new Set([...SEQ_READ_METHODS, ...SEQ_WRITE_METHODS]);

const RAW_QUERY_METHODS = new Set(['query', 'execute']);

export interface ExtractOptions {
  rootDir: string;
  maxFiles?: number;
  /**
   * Optional mapping from Sequelize model name → DB table name. When provided,
   * Sequelize-style call sites report the actual table; otherwise the model
   * name (lower-cased) is used as a best-effort match.
   */
  modelToTable?: Map<string, string>;
}

/**
 * Walks the workspace, extracts WHERE / JOIN / ORDER BY / GROUP BY column
 * references from both Sequelize calls and raw SQL. Purely static — no DB
 * connection, no execution.
 */
export async function extractQueryColumns(options: ExtractOptions): Promise<QueryColumnReference[]> {
  const { rootDir, maxFiles = 5000, modelToTable } = options;

  const files = await fg(FILE_GLOB, {
    cwd: rootDir,
    ignore: IGNORE,
    onlyFiles: true,
    absolute: true,
    suppressErrors: true,
  });
  const capped = files.slice(0, maxFiles);

  const out: QueryColumnReference[] = [];
  for (const abs of capped) {
    try {
      const source = await readFile(abs, 'utf8');
      const ast = parseSource(source, abs);
      const rel = path.relative(rootDir, abs).replace(/\\/g, '/');
      walk(ast, rel, modelToTable, out);
    } catch {
      // skip un-parseable file
    }
  }
  return out;
}

function walk(
  ast: File,
  filePath: string,
  modelToTable: Map<string, string> | undefined,
  out: QueryColumnReference[],
): void {
  traverse(ast, {
    CallExpression(p) {
      const callee = p.node.callee;
      if (callee.type !== 'MemberExpression' || callee.property.type !== 'Identifier') return;
      const method = callee.property.name;

      if (SEQ_ALL.has(method)) {
        const ref = extractFromSequelizeCall(p, method, filePath, modelToTable);
        if (ref) out.push(ref);
        return;
      }

      if (RAW_QUERY_METHODS.has(method)) {
        const refs = extractFromRawQueryCall(p, filePath);
        out.push(...refs);
      }
    },
  });
}

// ---- Sequelize call sites -----------------------------------------------

function extractFromSequelizeCall(
  p: NodePath<t.CallExpression>,
  method: string,
  filePath: string,
  modelToTable: Map<string, string> | undefined,
): QueryColumnReference | null {
  const callee = p.node.callee;
  if (callee.type !== 'MemberExpression' || callee.object.type !== 'Identifier') return null;

  const modelName = callee.object.name;
  const tableName = modelToTable?.get(modelName) ?? modelName.toLowerCase();
  const loc = p.node.loc?.start ?? { line: 0, column: 0 };

  // Options position: update/increment/decrement put it at args[1], everyone else at args[0].
  const opts =
    method === 'update' || method === 'increment' || method === 'decrement'
      ? p.node.arguments[1]
      : p.node.arguments[0];
  if (!opts || opts.type !== 'ObjectExpression') {
    return { filePath, lineNumber: loc.line, tableName, whereColumns: [], joinColumns: [], orderByColumns: [], groupByColumns: [], source: 'SEQUELIZE' };
  }

  const whereCols = extractWhereColumns(findProp(opts, 'where'));
  const orderCols = extractOrderColumns(findProp(opts, 'order'));
  const groupCols = extractGroupColumns(findProp(opts, 'group'));
  const joinCols = extractIncludeJoinColumns(findProp(opts, 'include'));

  return {
    filePath,
    lineNumber: loc.line,
    tableName,
    whereColumns: whereCols,
    joinColumns: joinCols,
    orderByColumns: orderCols,
    groupByColumns: groupCols,
    source: 'SEQUELIZE',
  };
}

function findProp(obj: t.ObjectExpression, name: string): t.ObjectProperty | null {
  for (const prop of obj.properties) {
    if (prop.type !== 'ObjectProperty') continue;
    if (prop.key.type === 'Identifier' && prop.key.name === name) return prop;
    if (prop.key.type === 'StringLiteral' && prop.key.value === name) return prop;
  }
  return null;
}

function extractWhereColumns(prop: t.ObjectProperty | null): string[] {
  if (!prop || prop.value.type !== 'ObjectExpression') return [];
  return objectKeyNames(prop.value);
}

function objectKeyNames(obj: t.ObjectExpression): string[] {
  const out: string[] = [];
  for (const p of obj.properties) {
    if (p.type !== 'ObjectProperty') continue;
    // Skip computed keys like [Op.or] — these wrap nested predicates, not column refs.
    if (p.computed) {
      if (p.value.type === 'ObjectExpression') out.push(...objectKeyNames(p.value));
      else if (p.value.type === 'ArrayExpression') {
        for (const el of p.value.elements) {
          if (el && el.type === 'ObjectExpression') out.push(...objectKeyNames(el));
        }
      }
      continue;
    }
    if (p.key.type === 'Identifier') out.push(p.key.name);
    else if (p.key.type === 'StringLiteral') out.push(p.key.value);
  }
  return out;
}

function extractOrderColumns(prop: t.ObjectProperty | null): string[] {
  if (!prop) return [];
  const v = prop.value;
  const out: string[] = [];
  // Common Sequelize shapes:
  //   order: [['createdAt', 'DESC']]
  //   order: ['createdAt']
  //   order: [['user', 'createdAt', 'DESC']]
  if (v.type === 'ArrayExpression') {
    for (const el of v.elements) {
      if (!el) continue;
      if (el.type === 'StringLiteral') out.push(el.value);
      if (el.type === 'ArrayExpression') {
        // first element is typically the column (or [include, column])
        const first = el.elements[0];
        if (first && first.type === 'StringLiteral') out.push(first.value);
      }
    }
  }
  return out;
}

function extractGroupColumns(prop: t.ObjectProperty | null): string[] {
  if (!prop) return [];
  const v = prop.value;
  if (v.type === 'StringLiteral') return [v.value];
  if (v.type === 'ArrayExpression') {
    const out: string[] = [];
    for (const el of v.elements) if (el && el.type === 'StringLiteral') out.push(el.value);
    return out;
  }
  return [];
}

function extractIncludeJoinColumns(prop: t.ObjectProperty | null): string[] {
  // We don't try to resolve include shapes fully — they describe a model graph,
  // not concrete join columns. Return [] for Phase 4; index advisor handles
  // join inference via raw SQL paths.
  void prop;
  return [];
}

// ---- Raw SQL call sites --------------------------------------------------

function extractFromRawQueryCall(
  p: NodePath<t.CallExpression>,
  filePath: string,
): QueryColumnReference[] {
  const first = p.node.arguments[0];
  if (!first) return [];
  const sql = staticString(first);
  if (!sql) return [];

  let ast: unknown;
  try {
    ast = sqlParser.astify(sql, { database: 'MySQL' });
  } catch {
    return [];
  }

  const stmts = Array.isArray(ast) ? ast : [ast];
  const refs: QueryColumnReference[] = [];
  for (const stmt of stmts) {
    if (!stmt || typeof stmt !== 'object') continue;
    const node = stmt as Record<string, unknown>;
    const tableName = readTableName(node);
    const whereColumns = collectColumnRefs(node.where);
    const orderByColumns = collectOrderColumns(node.orderby);
    const groupByColumns = collectColumnRefs(node.groupby);
    const joinColumns = collectJoinColumns(node.from);

    refs.push({
      filePath,
      lineNumber: p.node.loc?.start.line ?? 0,
      tableName,
      whereColumns,
      joinColumns,
      orderByColumns,
      groupByColumns,
      source: 'RAW_SQL',
    });
  }
  return refs;
}

function staticString(node: t.Node): string | null {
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

function readTableName(node: Record<string, unknown>): string | null {
  // For SELECT / DELETE: from = [{ table: 'orders', as: null, ... }]
  // For UPDATE: table = [{ table: 'orders', ... }]
  const from = node.from;
  if (Array.isArray(from) && from.length > 0) {
    const f0 = from[0];
    if (f0 && typeof f0 === 'object' && typeof (f0 as Record<string, unknown>).table === 'string') {
      return (f0 as Record<string, unknown>).table as string;
    }
  }
  const table = node.table;
  if (Array.isArray(table) && table.length > 0) {
    const t0 = table[0];
    if (t0 && typeof t0 === 'object' && typeof (t0 as Record<string, unknown>).table === 'string') {
      return (t0 as Record<string, unknown>).table as string;
    }
  }
  return null;
}

function collectColumnRefs(node: unknown): string[] {
  const out = new Set<string>();
  walk(node);
  return [...out];

  function walk(n: unknown): void {
    if (!n || typeof n !== 'object') return;
    const obj = n as Record<string, unknown>;
    if (obj.type === 'column_ref' && typeof obj.column === 'string') {
      out.add(obj.column);
    }
    if (obj.left) walk(obj.left);
    if (obj.right) walk(obj.right);
    if (Array.isArray(obj.value)) for (const v of obj.value) walk(v);
    if (Array.isArray(obj.expr)) for (const v of obj.expr) walk(v);
  }
}

function collectOrderColumns(orderby: unknown): string[] {
  if (!Array.isArray(orderby)) return [];
  const out: string[] = [];
  for (const item of orderby) {
    if (item && typeof item === 'object') {
      const expr = (item as Record<string, unknown>).expr;
      out.push(...collectColumnRefs(expr));
    }
  }
  return out;
}

function collectJoinColumns(from: unknown): string[] {
  if (!Array.isArray(from)) return [];
  const out: string[] = [];
  for (const entry of from) {
    if (!entry || typeof entry !== 'object') continue;
    const on = (entry as Record<string, unknown>).on;
    if (on) out.push(...collectColumnRefs(on));
  }
  return out;
}

function parseSource(source: string, filePath: string): File {
  const isTs = /\.(ts|tsx|mts|cts)$/.test(filePath);
  const isJsx = /\.(jsx|tsx)$/.test(filePath);
  return babelParse(source, {
    sourceType: 'unambiguous',
    allowReturnOutsideFunction: true,
    allowImportExportEverywhere: true,
    errorRecovery: true,
    plugins: [
      'classProperties',
      'classPrivateProperties',
      'classPrivateMethods',
      'decorators-legacy',
      'optionalChaining',
      'nullishCoalescingOperator',
      'objectRestSpread',
      'dynamicImport',
      'topLevelAwait',
      ...(isJsx ? (['jsx'] as const) : []),
      ...(isTs ? (['typescript'] as const) : (['flow'] as const)),
    ],
  });
}

import { Parser } from 'node-sql-parser';

const parser = new Parser();

export interface SqlAnalysis {
  parsed: boolean;
  statementType: string | null;
  hasSelectStar: boolean;
  hasWhere: boolean;
  hasLimit: boolean;
  hasOffset: boolean;
  /** Leading-wildcard LIKE patterns ('%abc', '%abc%'). */
  leadingWildcardLikes: string[];
  /** UPDATE / DELETE statement detected. */
  isDestructive: boolean;
}

const PARSER_OPTS = { database: 'MySQL' };

/**
 * Best-effort static analysis of a raw SQL string. Returns `parsed: false`
 * when the string can't be understood (template fragments with placeholders
 * tend to fail here). Callers should still flag SQL-injection separately
 * before reaching this — `parsed: false` is not a finding by itself.
 */
export function analyzeSql(sql: string): SqlAnalysis {
  const baseline: SqlAnalysis = {
    parsed: false,
    statementType: null,
    hasSelectStar: false,
    hasWhere: false,
    hasLimit: false,
    hasOffset: false,
    leadingWildcardLikes: [],
    isDestructive: false,
  };

  let ast: unknown;
  try {
    ast = parser.astify(sql, PARSER_OPTS);
  } catch {
    return baseline;
  }

  const root = Array.isArray(ast) ? ast[0] : ast;
  if (!root || typeof root !== 'object') return baseline;

  const node = root as Record<string, unknown>;
  baseline.parsed = true;
  baseline.statementType = typeof node.type === 'string' ? node.type : null;

  if (baseline.statementType === 'select') {
    baseline.hasSelectStar = detectSelectStar(node.columns);
    baseline.hasWhere = node.where !== null && node.where !== undefined;
    baseline.hasLimit = node.limit !== null && node.limit !== undefined;
    baseline.hasOffset = detectOffset(node.limit);
    baseline.leadingWildcardLikes = collectLeadingWildcardLikes(node.where);
  }

  if (baseline.statementType === 'update' || baseline.statementType === 'delete') {
    baseline.isDestructive = true;
    baseline.hasWhere = node.where !== null && node.where !== undefined;
  }

  return baseline;
}

function detectSelectStar(columns: unknown): boolean {
  // node-sql-parser uses `columns: '*'` for unqualified SELECT *.
  if (columns === '*') return true;
  if (Array.isArray(columns)) {
    for (const c of columns) {
      if (c === '*') return true;
      if (
        c &&
        typeof c === 'object' &&
        (c as Record<string, unknown>).expr &&
        typeof (c as Record<string, unknown>).expr === 'object'
      ) {
        const expr = (c as Record<string, unknown>).expr as Record<string, unknown>;
        if (expr.type === 'column_ref' && expr.column === '*') return true;
      }
    }
  }
  return false;
}

function detectOffset(limit: unknown): boolean {
  if (!limit || typeof limit !== 'object') return false;
  const obj = limit as Record<string, unknown>;
  // node-sql-parser shape: { seperator: 'offset', value: [{...rows}, {...offset}] }
  if (obj.seperator === 'offset') return true;
  if (Array.isArray(obj.value) && obj.value.length > 1) return true;
  return false;
}

function collectLeadingWildcardLikes(where: unknown): string[] {
  const out: string[] = [];
  walkWhere(where, (node) => {
    if (
      typeof node === 'object' &&
      node !== null &&
      (node as Record<string, unknown>).type === 'binary_expr'
    ) {
      const expr = node as Record<string, unknown>;
      const op = String(expr.operator ?? '').toUpperCase();
      if (op === 'LIKE' || op === 'NOT LIKE') {
        const right = expr.right as Record<string, unknown> | undefined;
        if (right && right.type === 'string' && typeof right.value === 'string') {
          if (right.value.startsWith('%')) out.push(right.value);
        }
      }
    }
  });
  return out;
}

function walkWhere(node: unknown, fn: (n: unknown) => void): void {
  if (!node || typeof node !== 'object') return;
  fn(node);
  const obj = node as Record<string, unknown>;
  if (obj.left) walkWhere(obj.left, fn);
  if (obj.right) walkWhere(obj.right, fn);
  if (Array.isArray(obj.value)) for (const v of obj.value) walkWhere(v, fn);
}

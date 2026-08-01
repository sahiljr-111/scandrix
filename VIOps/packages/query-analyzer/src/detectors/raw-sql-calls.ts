import type { NodePath } from '@babel/traverse';
import type * as t from '@babel/types';
import { locOf, readMethodCall, snippetOf, staticString } from '../ast-helpers.js';
import { analyzeSql } from '../sql-checks.js';
import type { QueryFindingOutput } from '../analyzer.js';
import type { SchemaRegistry } from '../schema-registry.js';

const RAW_QUERY_METHODS = new Set(['query', 'execute', 'raw']);

/**
 * Inspects raw-SQL-style call sites: `sequelize.query(...)`, `connection.query(...)`,
 * `db.execute(...)`, `pool.query(...)`. Returns findings for SQL injection
 * shape AND for the SQL body itself (via node-sql-parser).
 *
 * The injection check is conservative: any non-static-string first argument
 * to a `.query()`-shaped call earns a finding, because there is no way to
 * prove parametrization at static analysis time without flow analysis.
 */
export function inspectRawQueryCall(
  path: NodePath<t.CallExpression>,
  source: string,
  filePath: string,
  schema: SchemaRegistry,
): QueryFindingOutput[] {
  void source;
  const call = readMethodCall(path.node);
  if (!call) return [];
  if (!RAW_QUERY_METHODS.has(call.methodName)) return [];

  const firstArg = path.node.arguments[0];
  if (!firstArg) return [];

  const sqlPreview = sqlTextFromArg(firstArg);
  if (!schema.isKnownSchemaQueryCall(call, sqlPreview)) return [];

  const { line, column } = locOf(path.node);
  const baseline = {
    filePath,
    lineNumber: line,
    columnNumber: column,
    methodName: call.methodName,
    receiverName: call.receiverName,
    snippet: snippetOf(path.node),
  } as const;

  // --- SQL_INJECTION: template literal with expressions ---
  if (firstArg.type === 'TemplateLiteral' && firstArg.expressions.length > 0) {
    return [
      {
        ...baseline,
        severity: 'CRITICAL',
        category: 'SQL_INJECTION',
        sqlText: null,
        message:
          `Template literal with interpolation passed to ${call.receiverChain}.${call.methodName}(). ` +
          `Variables are spliced directly into the SQL — classic injection vector.`,
        recommendation:
          `Use parameterized queries: pass values via the replacements / bind option ` +
          `(Sequelize) or use a prepared statement with '?' placeholders (mysql2). ` +
          `Never interpolate user input into the SQL string.`,
      },
    ];
  }

  // --- SQL_INJECTION: string concatenation ---
  if (firstArg.type === 'BinaryExpression' && firstArg.operator === '+') {
    if (containsNonLiteral(firstArg)) {
      return [
        {
          ...baseline,
          severity: 'CRITICAL',
          category: 'SQL_INJECTION',
          sqlText: null,
          message:
            `String concatenation used to build the SQL passed to ` +
            `${call.receiverChain}.${call.methodName}(). Any non-literal in the chain is a ` +
            `potential injection vector.`,
          recommendation:
            `Parameterize the dynamic parts. Sequelize: ` +
            `sequelize.query('SELECT … WHERE id = :id', { replacements: { id } }). ` +
            `mysql2: connection.execute('SELECT … WHERE id = ?', [id]).`,
        },
      ];
    }
  }

  // --- RAW_QUERY_DYNAMIC_INPUT: argument is a bare identifier (probably an external variable) ---
  if (firstArg.type === 'Identifier') {
    return [
      {
        ...baseline,
        severity: 'HIGH',
        category: 'RAW_QUERY_DYNAMIC_INPUT',
        sqlText: null,
        message:
          `${call.receiverChain}.${call.methodName}() received its SQL via a variable. ` +
          `Static analysis cannot prove the SQL is safe — review whether any user input flows in.`,
        recommendation:
          `If the variable is constructed from user input, switch to parameterized queries. ` +
          `If the SQL is a fixed constant, inline the literal so reviewers (and this analyzer) ` +
          `can verify it.`,
      },
    ];
  }

  // --- Static SQL: parse with node-sql-parser and emit shape findings ---
  const sql = staticString(firstArg);
  if (!sql) return [];

  const analysis = analyzeSql(sql);
  const findings: QueryFindingOutput[] = [];

  if (analysis.isDestructive && !analysis.hasWhere) {
    findings.push({
      ...baseline,
      severity: 'CRITICAL',
      category: 'DESTRUCTIVE_MISSING_WHERE',
      sqlText: sql,
      message: `Raw ${analysis.statementType?.toUpperCase()} statement has no WHERE clause — affects every row.`,
      recommendation:
        `Add a WHERE clause. If a full-table operation is intentional, do it via an explicit ` +
        `migration with code review and a backup, not via an ad-hoc query call.`,
    });
  }

  if (analysis.hasSelectStar) {
    findings.push({
      ...baseline,
      severity: 'LOW',
      category: 'SELECT_STAR',
      sqlText: sql,
      message: `Raw SQL uses SELECT * — fetches every column whether the caller needs it or not.`,
      recommendation:
        `Enumerate the columns the caller actually uses. On wide tables (or tables with BLOB/JSON ` +
        `columns) this is the cheapest perf win available.`,
    });
  }

  if (analysis.statementType === 'select' && !analysis.hasLimit) {
    findings.push({
      ...baseline,
      severity: 'MEDIUM',
      category: 'MISSING_LIMIT',
      sqlText: sql,
      message: `Raw SELECT has no LIMIT — entire result set is returned and buffered in memory.`,
      recommendation: `Add LIMIT (paired with cursor-style WHERE for pagination), or convert to a streaming read.`,
    });
  }

  if (analysis.hasOffset) {
    findings.push({
      ...baseline,
      severity: 'LOW',
      category: 'OFFSET_PAGINATION',
      sqlText: sql,
      message: `Raw SELECT uses OFFSET — DB must scan and discard N rows on every page beyond the first.`,
      recommendation: `Replace OFFSET with cursor pagination (WHERE id > :lastId LIMIT N).`,
    });
  }

  for (const pattern of analysis.leadingWildcardLikes) {
    findings.push({
      ...baseline,
      severity: 'MEDIUM',
      category: 'LIKE_LEADING_WILDCARD',
      sqlText: sql,
      message: `LIKE pattern '${pattern}' starts with '%' — prevents index usage, forces a scan.`,
      recommendation:
        `Restructure to a prefix LIKE ('foo%'), or move full-text search to a FULLTEXT index ` +
        `or an external engine (OpenSearch / Meilisearch).`,
    });
  }

  return findings;
}

function sqlTextFromArg(node: t.Node): string | null {
  const literal = staticString(node);
  if (literal) return literal;
  if (node.type === 'TemplateLiteral') {
    return node.quasis.map((q) => q.value.cooked ?? '').join('?');
  }
  if (node.type === 'BinaryExpression' && node.operator === '+') {
    const left = sqlTextFromArg(node.left);
    const right = sqlTextFromArg(node.right);
    if (left || right) return `${left ?? ''}${right ?? ''}`;
  }
  return null;
}

function containsNonLiteral(node: t.Node): boolean {
  if (node.type === 'StringLiteral') return false;
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0) return false;
  if (node.type === 'BinaryExpression' && node.operator === '+') {
    return containsNonLiteral(node.left) || containsNonLiteral(node.right);
  }
  return true;
}

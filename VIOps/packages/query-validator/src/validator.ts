import { Parser } from 'node-sql-parser';
import type {
  InspectedTable,
  QueryEstimatedImpact,
  QueryIssueCategory,
  QueryIssueSeverity,
  QueryRiskLevel,
} from '@scandrix/shared-types';
import { detectDdlIssues } from './detectors/ddl.js';
import { detectDmlIssues } from './detectors/dml.js';
import { generateRollback } from './rollback.js';

const sqlParser = new Parser();

export interface QuerySchemaContext {
  databaseName: string;
  /** Snapshot of every table in the target DB at analyze-time. */
  tables: InspectedTable[];
  /**
   * Threshold (in rows) above which write operations are treated as
   * production-significant. Default 1,000,000.
   */
  largeTableThreshold?: number;
}

export interface ValidateQueryInput {
  sql: string;
  schema: QuerySchemaContext;
}

export interface ValidatedIssue {
  severity: QueryIssueSeverity;
  category: QueryIssueCategory;
  tableName: string | null;
  columnName: string | null;
  message: string;
  recommendation: string;
  details: Record<string, unknown> | null;
}

export interface ValidateQueryResult {
  /** Parsed-successfully? null when SQL is unparseable. */
  statementType: string | null;
  riskLevel: QueryRiskLevel;
  safetyScore: number;
  issues: ValidatedIssue[];
  /** A safer rewrite when we have one. null otherwise. */
  optimizedSql: string | null;
  /** Inverse SQL when generatable. Always text-only — never executed automatically. */
  rollbackSql: string | null;
  /** Estimated production impact based on snapshot row counts. */
  estimatedImpact: QueryEstimatedImpact;
  executionRecommendation: string;
  suggestedWindow: string | null;
  monitoringNotes: string;
}

/**
 * The Phase 6 entry point. Pure: takes a SQL string + snapshot context,
 * returns a structured risk assessment. Never connects to a DB, never
 * generates AI text — just rule-based static validation.
 */
export function validateQuery(input: ValidateQueryInput): ValidateQueryResult {
  const issues: ValidatedIssue[] = [];

  let ast: unknown;
  try {
    ast = sqlParser.astify(input.sql, { database: 'MySQL' });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'SQL parse failed.';
    issues.push({
      severity: 'CRITICAL',
      category: 'UNPARSEABLE_SQL',
      tableName: null,
      columnName: null,
      message: `SQL could not be parsed: ${message}`,
      recommendation:
        'Fix the syntax. If the SQL uses a MySQL-specific construct the parser does not handle, simplify or split into separate statements.',
      details: { parseError: message },
    });
    return buildResult(null, issues, input);
  }

  const stmts = Array.isArray(ast) ? ast : [ast];
  const lastType = stmts.length > 0 ? readType(stmts[stmts.length - 1]) : null;

  for (const stmt of stmts) {
    const stmtType = readType(stmt);
    if (!stmt || typeof stmt !== 'object') continue;
    const obj = stmt as Record<string, unknown>;

    switch (stmtType) {
      case 'alter':
      case 'create':
      case 'drop':
        issues.push(...detectDdlIssues(stmtType, obj, input.schema));
        break;
      case 'update':
      case 'delete':
      case 'select':
      case 'insert':
        issues.push(...detectDmlIssues(stmtType, obj, input.schema));
        break;
      default:
        // unknown — fall through; the detectors don't fire
        break;
    }
  }

  return buildResult(lastType, issues, input);
}

function readType(node: unknown): string | null {
  if (!node || typeof node !== 'object') return null;
  const t = (node as Record<string, unknown>).type;
  return typeof t === 'string' ? t.toLowerCase() : null;
}

function buildResult(
  statementType: string | null,
  issues: ValidatedIssue[],
  input: ValidateQueryInput,
): ValidateQueryResult {
  const { safetyScore, riskLevel } = computeRisk(issues);
  const rollbackSql = generateRollback(input.sql);

  // Estimate impact from the largest affected table found in the issues.
  const impact = computeEstimatedImpact(issues, statementType, input.schema);

  const executionRecommendation = recommendExecution(riskLevel, statementType);
  const suggestedWindow = recommendWindow(riskLevel);
  const monitoringNotes = recommendMonitoring(riskLevel, statementType);

  return {
    statementType,
    riskLevel,
    safetyScore,
    issues,
    optimizedSql: null,
    rollbackSql,
    estimatedImpact: impact,
    executionRecommendation,
    suggestedWindow,
    monitoringNotes,
  };
}

const SEVERITY_PENALTY: Record<QueryIssueSeverity, number> = {
  CRITICAL: 35,
  HIGH: 18,
  MEDIUM: 8,
  LOW: 3,
  INFO: 0,
};

function computeRisk(issues: ValidatedIssue[]): {
  safetyScore: number;
  riskLevel: QueryRiskLevel;
} {
  const penalty = issues.reduce((acc, i) => acc + SEVERITY_PENALTY[i.severity], 0);
  const safetyScore = Math.max(0, Math.min(100, 100 - penalty));
  const hasCritical = issues.some((i) => i.severity === 'CRITICAL');
  const hasHigh = issues.some((i) => i.severity === 'HIGH');

  let riskLevel: QueryRiskLevel;
  if (hasCritical) riskLevel = 'CRITICAL';
  else if (hasHigh) riskLevel = 'HIGH';
  else if (safetyScore >= 90) riskLevel = 'SAFE';
  else if (safetyScore >= 75) riskLevel = 'LOW';
  else riskLevel = 'MEDIUM';

  return { safetyScore, riskLevel };
}

function computeEstimatedImpact(
  issues: ValidatedIssue[],
  statementType: string | null,
  schema: QuerySchemaContext,
): QueryEstimatedImpact {
  // For DML on a known table, the worst-case affected rows is TABLE_ROWS.
  // Real affected rows depend on the WHERE — without EXPLAIN we approximate.
  const tableNames = new Set<string>();
  for (const i of issues) if (i.tableName) tableNames.add(i.tableName.toLowerCase());
  let tableRowCount: number | null = null;
  for (const t of schema.tables) {
    if (tableNames.has(t.tableName.toLowerCase())) {
      const rc = t.rowCount ?? 0;
      if (rc > (tableRowCount ?? 0)) tableRowCount = rc;
    }
  }

  let lockRisk: QueryEstimatedImpact['lockRisk'] = 'unknown';
  let notes: string | null = null;

  if (statementType === 'select') {
    lockRisk = 'none';
    notes = 'Read-only statement; no write locks taken.';
  } else if (statementType === 'update' || statementType === 'delete' || statementType === 'insert') {
    if (tableRowCount && tableRowCount > (schema.largeTableThreshold ?? 1_000_000)) {
      lockRisk = 'long';
      notes =
        `Target table has ~${formatRowCount(tableRowCount)} rows. Without a covering ` +
        `WHERE + index, this statement could lock or block writers for an extended period.`;
    } else if (tableRowCount && tableRowCount > 100_000) {
      lockRisk = 'short';
      notes = `Target table has ~${formatRowCount(tableRowCount)} rows.`;
    } else {
      lockRisk = 'short';
    }
  } else if (statementType === 'alter') {
    if (tableRowCount && tableRowCount > (schema.largeTableThreshold ?? 1_000_000)) {
      lockRisk = 'long';
      notes =
        `ALTER on a table with ~${formatRowCount(tableRowCount)} rows. Do NOT run as a ` +
        `direct ALTER on a hot table — use gh-ost or pt-online-schema-change.`;
    } else {
      lockRisk = 'short';
    }
  }

  return {
    affectedRows: tableRowCount,
    tableRowCount,
    lockRisk,
    notes,
  };
}

function formatRowCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

function recommendExecution(riskLevel: QueryRiskLevel, statementType: string | null): string {
  switch (riskLevel) {
    case 'SAFE':
      return statementType === 'select'
        ? 'Safe to run on-demand.'
        : 'Safe to run on-demand. Click Execute now to apply.';
    case 'LOW':
      return 'Low risk. Review the issues, then click Execute now with confirmation.';
    case 'MEDIUM':
      return 'Medium risk. Confirm with an approval note. Prefer scheduling for off-peak.';
    case 'HIGH':
      return 'High risk. Schedule for off-peak only. Online schema-change tools strongly recommended for large-table ALTERs.';
    case 'CRITICAL':
      return 'CRITICAL — DO NOT execute as-is. Resolve the issues or use the optimized SQL. If you must proceed, schedule strictly off-peak and bring a DBA.';
  }
}

function recommendWindow(riskLevel: QueryRiskLevel): string | null {
  switch (riskLevel) {
    case 'SAFE':
    case 'LOW':
      return null;
    case 'MEDIUM':
      return 'Off-peak preferred (e.g., 02:00–04:00 IST).';
    case 'HIGH':
    case 'CRITICAL':
      return 'Off-peak required (e.g., 02:00–04:00 IST). Confirm low traffic via monitoring before execution.';
  }
}

function recommendMonitoring(riskLevel: QueryRiskLevel, statementType: string | null): string {
  if (statementType === 'select') return 'Watch query response time and connection pool usage.';
  const baseline = [
    'Tail SHOW PROCESSLIST during the run.',
    'Monitor replication lag if replicas are involved.',
    'Watch CPU, IOPS, and active connections via your DB metrics dashboard.',
  ];
  if (riskLevel === 'HIGH' || riskLevel === 'CRITICAL') {
    baseline.push('Have a rollback runbook open before clicking execute.');
  }
  return baseline.join(' ');
}

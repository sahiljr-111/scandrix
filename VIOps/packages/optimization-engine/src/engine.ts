import type {
  InspectedTable,
  InspectionResult,
  OptimizationArea,
  OptimizationAreaCount,
  OptimizationCategory,
  OptimizationImpact,
  OptimizationSeverity,
  OptimizationSeverityCount,
  QueryColumnReference,
} from '@scandrix/shared-types';
import { detectIndexFindings } from './detectors/index-advisor.js';
import { detectSchemaFindings } from './detectors/schema-optimizer.js';
import { computeScores } from './scoring.js';

export interface OptimizationInput {
  snapshot: InspectionResult;
  /** Query column references gathered from the cloned workspace. */
  queryColumns: QueryColumnReference[];
}

export interface OptimizationFindingOutput {
  severity: OptimizationSeverity;
  area: OptimizationArea;
  category: OptimizationCategory;
  tableName: string | null;
  columnName: string | null;
  indexName: string | null;
  columns: string[] | null;
  details: Record<string, unknown> | null;
  impactEstimate: OptimizationImpact | null;
  message: string;
  recommendation: string;
  /** Suggested DDL for the user to review. Never auto-executed. */
  suggestedSql: string | null;
}

export interface OptimizationOutput {
  findings: OptimizationFindingOutput[];
  scores: {
    healthScore: number;
    indexingScore: number;
    optimizationScore: number;
  };
  counts: {
    bySeverity: OptimizationSeverityCount;
    byCategory: Partial<Record<OptimizationCategory, number>>;
    byArea: OptimizationAreaCount;
  };
}

/**
 * Top-level optimization run. Combines:
 *   - Phase 2 DB snapshot (tables + columns + indexes)
 *   - Workspace query column references (extracted by query-column-extractor)
 * Produces a flat list of findings plus three scores.
 */
export function runOptimization(input: OptimizationInput): OptimizationOutput {
  const { snapshot, queryColumns } = input;

  // Index `tablesByName` once — both detectors and the advisor scan it.
  const tablesByName = new Map<string, InspectedTable>();
  for (const t of snapshot.tables) {
    tablesByName.set(t.tableName.toLowerCase(), t);
  }

  const indexFindings = detectIndexFindings({ snapshot, tablesByName, queryColumns });
  const schemaFindings = detectSchemaFindings({ snapshot });

  const findings = [...indexFindings, ...schemaFindings];
  const counts = countFindings(findings);
  const scores = computeScores(counts);

  return { findings, scores, counts };
}

const ZERO_SEVERITY: OptimizationSeverityCount = {
  CRITICAL: 0,
  HIGH: 0,
  MEDIUM: 0,
  LOW: 0,
  INFO: 0,
};

const ZERO_AREA: OptimizationAreaCount = { INDEX: 0, SCHEMA: 0 };

function countFindings(findings: OptimizationFindingOutput[]) {
  const bySeverity: OptimizationSeverityCount = { ...ZERO_SEVERITY };
  const byCategory: Partial<Record<OptimizationCategory, number>> = {};
  const byArea: OptimizationAreaCount = { ...ZERO_AREA };
  for (const f of findings) {
    bySeverity[f.severity]++;
    byCategory[f.category] = (byCategory[f.category] ?? 0) + 1;
    byArea[f.area]++;
  }
  return { bySeverity, byCategory, byArea };
}

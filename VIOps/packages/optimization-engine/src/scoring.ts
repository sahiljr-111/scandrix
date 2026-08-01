import type {
  OptimizationAreaCount,
  OptimizationCategory,
  OptimizationSeverity,
  OptimizationSeverityCount,
} from '@scandrix/shared-types';

interface CountsBundle {
  bySeverity: OptimizationSeverityCount;
  byCategory: Partial<Record<OptimizationCategory, number>>;
  byArea: OptimizationAreaCount;
}

/**
 * Per-severity penalty (subtracted from 100). Calibrated so:
 *   - one CRITICAL drops the score by 25 (an outright bug)
 *   - one HIGH drops it by 10
 *   - MEDIUM/LOW/INFO contribute incrementally without dominating
 * Scores are clamped to [0, 100].
 */
const SEVERITY_PENALTY: Record<OptimizationSeverity, number> = {
  CRITICAL: 25,
  HIGH: 10,
  MEDIUM: 3,
  LOW: 1,
  INFO: 0,
};

const INDEX_CATEGORIES = new Set<OptimizationCategory>([
  'MISSING_INDEX',
  'DUPLICATE_INDEX',
  'UNUSED_INDEX',
  'OVER_INDEXING',
  'WRONG_COMPOSITE_ORDERING',
]);

const SCHEMA_CATEGORIES = new Set<OptimizationCategory>([
  'WRONG_DATATYPE',
  'OVERSIZED_DATATYPE',
  'NULLABLE_MISUSE',
  'BAD_DEFAULT',
]);

export function computeScores(counts: CountsBundle): {
  healthScore: number;
  indexingScore: number;
  optimizationScore: number;
} {
  // The simple count-based scoring above is one input; we also need the
  // area split. Re-derive area+severity by scanning categories.
  //
  // Inputs we have today (counts) don't preserve per-finding (severity, area)
  // pairs, so we approximate using two area-weighted formulas:
  //   indexingScore weight = penalty * (INDEX area share of all findings)
  //   optimizationScore weight = penalty * (SCHEMA area share of all findings)
  // This is good enough for a 0–100 health-style rating.

  const totalFindings = counts.byArea.INDEX + counts.byArea.SCHEMA;
  const overallPenalty = sumSeverityPenalty(counts.bySeverity);

  if (totalFindings === 0) {
    return { healthScore: 100, indexingScore: 100, optimizationScore: 100 };
  }

  const indexShare = counts.byArea.INDEX / totalFindings;
  const schemaShare = counts.byArea.SCHEMA / totalFindings;

  const indexingScore = clamp(100 - Math.round(overallPenalty * indexShare));
  const optimizationScore = clamp(100 - Math.round(overallPenalty * schemaShare));

  // Health = weighted blend: 60% indexing + 40% schema (indexes have outsize
  // perf impact in OLTP — easy to weight the other way for OLAP workloads).
  const healthScore = clamp(Math.round(indexingScore * 0.6 + optimizationScore * 0.4));

  return { healthScore, indexingScore, optimizationScore };
  // Touch unused param to make linters happy until we expand to per-category weighting.
  void INDEX_CATEGORIES;
  void SCHEMA_CATEGORIES;
}

function sumSeverityPenalty(by: OptimizationSeverityCount): number {
  return (
    by.CRITICAL * SEVERITY_PENALTY.CRITICAL +
    by.HIGH * SEVERITY_PENALTY.HIGH +
    by.MEDIUM * SEVERITY_PENALTY.MEDIUM +
    by.LOW * SEVERITY_PENALTY.LOW +
    by.INFO * SEVERITY_PENALTY.INFO
  );
}

function clamp(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, n));
}

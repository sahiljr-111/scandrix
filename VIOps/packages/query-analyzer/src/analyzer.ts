import { readFile } from 'node:fs/promises';
import path from 'node:path';
import fg from 'fast-glob';
import { parse as babelParse } from '@babel/parser';
import _traverse, { type NodePath } from '@babel/traverse';
import type { File } from '@babel/types';
import * as t from '@babel/types';
import type {
  QueryFindingCategory,
  QueryFindingSeverity,
} from '@scandrix/shared-types';
import { inspectSequelizeCall } from './detectors/sequelize-calls.js';
import { inspectRawQueryCall } from './detectors/raw-sql-calls.js';
import { collectPatternFindings } from './detectors/patterns.js';
import { SchemaRegistry, type SchemaEntityInput } from './schema-registry.js';

const traverse = (
  (_traverse as unknown as { default?: typeof _traverse }).default ?? _traverse
) as typeof _traverse;

export interface AnalyzeRepositoryOptions {
  /** Absolute path to repo root (the cloned workspace). */
  rootDir: string;
  /** Parsed Sequelize models/tables for this scan — scopes findings to app schema. */
  schemaEntities?: SchemaEntityInput[];
  /** Extra globs to skip on top of the built-in ignore list. */
  extraIgnore?: string[];
  /** Hard cap on files inspected. Default 5000. */
  maxFiles?: number;
}

export interface QueryFindingOutput {
  severity: QueryFindingSeverity;
  category: QueryFindingCategory;
  filePath: string;
  lineNumber: number;
  columnNumber: number | null;
  methodName: string | null;
  receiverName: string | null;
  snippet: string | null;
  sqlText: string | null;
  message: string;
  recommendation: string;
}

export interface AnalyzeResult {
  findings: QueryFindingOutput[];
  filesAnalyzed: number;
  filesSkipped: number;
  durationMs: number;
}

const DEFAULT_INCLUDE_GLOB = '**/*.{js,ts,mjs,cjs,jsx,tsx}';
const DEFAULT_IGNORE = [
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
  // Sequelize migrations are intentionally raw SQL-ish; analyzing them
  // creates a lot of noise. Phase 3 skips them; a future migration phase
  // analyzes them with different rules.
  '**/migrations/**',
  '**/seeders/**',
];

/**
 * Walks every JS/TS file in the repo, runs the AST detectors on each, and
 * returns a flat list of QueryFinding rows ready for persistence.
 *
 * Failures in individual files (syntax errors etc.) are isolated — the file
 * is skipped and the rest of the repo is still analyzed.
 */
export async function analyzeRepository(options: AnalyzeRepositoryOptions): Promise<AnalyzeResult> {
  const startedAt = Date.now();
  const { rootDir, extraIgnore = [], maxFiles = 5000, schemaEntities = [] } = options;
  const schema = new SchemaRegistry(schemaEntities);

  const files = await fg(DEFAULT_INCLUDE_GLOB, {
    cwd: rootDir,
    ignore: [...DEFAULT_IGNORE, ...extraIgnore],
    onlyFiles: true,
    absolute: true,
    dot: false,
    suppressErrors: true,
  });

  const capped = files.slice(0, maxFiles);
  const skipped = files.length - capped.length;

  const findings: QueryFindingOutput[] = [];
  let analyzed = 0;

  for (const abs of capped) {
    const rel = path.relative(rootDir, abs).replace(/\\/g, '/');
    try {
      const source = await readFile(abs, 'utf8');
      const ast = parseSource(source, abs);
      analyzeFile(ast, source, rel, findings, schema);
      analyzed++;
    } catch (err) {
      // Don't surface every parse error as a finding — Phase 3 is about
      // queries, not parser health. We could emit PARSE_UNAVAILABLE info
      // entries here later; for now silently skip.
      void err;
    }
  }

  return {
    findings,
    filesAnalyzed: analyzed,
    filesSkipped: skipped,
    durationMs: Date.now() - startedAt,
  };
}

function analyzeFile(
  ast: File,
  source: string,
  relativePath: string,
  findings: QueryFindingOutput[],
  schema: SchemaRegistry,
): void {
  // Collect pattern findings (N+1, transaction misuse) — these need broader
  // context than a single CallExpression visitor can provide.
  const patternFindings = collectPatternFindings(ast, source, relativePath, schema);
  findings.push(...patternFindings);

  // Per-call findings (Sequelize and raw query call sites).
  traverse(ast, {
    CallExpression(p: NodePath<t.CallExpression>) {
      // Two possible matches per call: Sequelize-style OR raw query. Try both.
      const fromSequelize = inspectSequelizeCall(p, source, relativePath, schema);
      if (fromSequelize.length > 0) {
        findings.push(...fromSequelize);
        return;
      }
      const fromRaw = inspectRawQueryCall(p, source, relativePath, schema);
      if (fromRaw.length > 0) {
        findings.push(...fromRaw);
      }
    },
  });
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

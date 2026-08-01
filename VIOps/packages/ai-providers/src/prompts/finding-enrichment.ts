import { createHash } from 'node:crypto';
import type { AiEnrichmentResult, AiFindingKind } from '@scandrix/shared-types';

/**
 * What we send to the AI for any single finding. The shape stays stable
 * across drift / query / optimization findings — only the body text differs.
 */
export interface FindingEnrichmentInput {
  kind: AiFindingKind;
  category: string;
  severity: string;
  /** Static-analysis-generated explanation. The AI enriches this, not replaces. */
  detectorMessage: string;
  /** Static-analysis recommendation. AI may refine or contextualize. */
  detectorRecommendation: string;
  /** Identifiers (table/column/index/file/line) that scope the finding. */
  context: Record<string, unknown>;
  /** Optional snippet of source or SQL the finding fired on. */
  snippet?: string;
  /** Meaningful (non-null, non-empty) values from the live DB column. */
  columnSamples?: string[];
  columnAllSamples?: string[];
  distinctSampleCount?: number;
  maxSampleLength?: number;
  minSampleLength?: number;
  meaningfulRowCount?: number;
  /** True when live DB sampling ran for this drift column. */
  columnSamplesResolved?: boolean;
}

const PROMPT_VERSION = 'v4';

const DRIFT_COLUMN_SYSTEM_PROMPT = `You are Scandrix, a senior MySQL + Sequelize advisor.

A drift detector found a schema mismatch between a Sequelize model and the live database. You are given ACTUAL meaningful sample values (NULL and empty strings already filtered out) from recent rows in the column.

Your job: output exactly ONE sentence recommending what Sequelize type the model should use based on the REAL stored data.

RULES:
1. ONE sentence only. No headings, bullets, sections, or line breaks.
2. Base the type on the sample values and max length — NOT on blindly matching the DB column definition.
   - values "1","2","3","4" → TINYINT/SMALLINT, not STRING(255).
   - LENGTH_MISMATCH: if max sample length exceeds the DB varchar length, keep the LARGER model size (e.g. STRING(255)); only shrink to match DB if every sample fits within the DB limit.
   - Mixed short + long text values → size for the longest real sample, not the DB default.
3. Scandrix treats the Sequelize model as source of truth — recommend updating the MODEL, not ALTER TABLE, unless samples prove the DB type is too small for stored values.
4. Name the concrete Sequelize type in the sentence.
5. Advisory only — never suggest auto-executing DDL.

RESPONSE FORMAT (JSON only):
{ "summary": "your one-line recommendation" }`;

const DEFAULT_SYSTEM_PROMPT = `You are Scandrix, a senior database operations advisor.

Give exactly ONE sentence of actionable guidance for the finding below.

RULES:
1. ONE sentence only. No headings, bullets, or sections.
2. Advisory only — never recommend automatic execution of DDL or DML.
3. Be specific and practical.

RESPONSE FORMAT (JSON only):
{ "summary": "your one-line recommendation" }`;

export function buildFindingEnrichmentPrompt(input: FindingEnrichmentInput): {
  systemPrompt: string;
  userPrompt: string;
  promptHash: string;
} {
  const systemPrompt = isDriftColumnFinding(input) ? DRIFT_COLUMN_SYSTEM_PROMPT : DEFAULT_SYSTEM_PROMPT;
  const userPrompt = renderUserPrompt(input);
  return {
    systemPrompt,
    userPrompt,
    promptHash: hashPrompt(systemPrompt, userPrompt),
  };
}

function isDriftColumnFinding(input: FindingEnrichmentInput): boolean {
  return (
    input.kind === 'DRIFT' &&
    typeof input.context.column === 'string' &&
    input.context.column.length > 0
  );
}

function renderUserPrompt(input: FindingEnrichmentInput): string {
  const ctxLines = Object.entries(input.context)
    .filter(([, v]) => v !== null && v !== undefined && v !== '')
    .map(([k, v]) => `  ${k}: ${formatValue(v)}`)
    .join('\n');

  const parts: string[] = [
    `KIND: ${input.kind}`,
    `CATEGORY: ${input.category}`,
    `SEVERITY: ${input.severity}`,
    '',
    'CONTEXT:',
    ctxLines || '  (none)',
    '',
    'DETECTOR FINDING:',
    input.detectorMessage,
    '',
    'DETECTOR RECOMMENDATION:',
    input.detectorRecommendation,
  ];

  if (input.columnSamples && input.columnSamples.length > 0) {
    const meta: string[] = [
      `${input.columnSamples.length} meaningful values`,
      `${input.distinctSampleCount ?? 'unknown'} distinct`,
    ];
    if (input.maxSampleLength !== undefined) {
      meta.push(`longest sample ${input.maxSampleLength} chars`);
    }
    if (input.meaningfulRowCount !== undefined) {
      meta.push(`${input.meaningfulRowCount} non-empty rows from drift table`);
    }
    parts.push(
      '',
      `LIVE COLUMN SAMPLES (${meta.join(', ')}):`,
      input.columnSamples.map((v) => `  - ${JSON.stringify(v)} (${v.length} chars)`).join('\n'),
    );
  }

  if (input.snippet) {
    parts.push('', 'SNIPPET:', '```', input.snippet, '```');
  }
  return parts.join('\n');
}

function formatValue(v: unknown): string {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return JSON.stringify(v);
}

function hashPrompt(systemPrompt: string, userPrompt: string): string {
  return createHash('sha256')
    .update(PROMPT_VERSION)
    .update('\0')
    .update(systemPrompt)
    .update('\0')
    .update(userPrompt)
    .digest('hex')
    .substring(0, 32);
}

/**
 * Parses the AI's JSON response into a structured enrichment result.
 * Tolerant: strips code fences, accepts missing optional fields. Throws on
 * unrecoverable malformations so the caller can fall back to "AI failed".
 */
export function parseFindingEnrichmentResponse(
  rawText: string,
  meta: { model: string; inputTokens: number; outputTokens: number },
): AiEnrichmentResult {
  const cleaned = stripCodeFences(rawText).trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch (err) {
    throw new Error(
      `AI returned non-JSON enrichment: ${(err as Error).message}. First 200 chars: ${cleaned.substring(0, 200)}`,
    );
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('AI enrichment response is not a JSON object.');
  }
  const obj = parsed as Record<string, unknown>;
  const summary = typeof obj.summary === 'string' ? obj.summary.trim() : '';
  if (!summary) {
    throw new Error('AI enrichment response missing required "summary" field.');
  }
  return {
    summary,
    saferAlternative: null,
    productionImpact: null,
    notes: null,
    usage: { inputTokens: meta.inputTokens, outputTokens: meta.outputTokens },
    model: meta.model,
  };
}

function stripCodeFences(s: string): string {
  // Models sometimes wrap JSON in ```json ... ``` despite our instruction.
  return s.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '');
}

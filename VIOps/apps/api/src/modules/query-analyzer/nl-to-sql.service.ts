import { Inject, Injectable, Logger } from '@nestjs/common';
import type { AiProvider } from '@scandrix/ai-providers';
import type { InspectedTable } from '@scandrix/shared-types';
import { AI_PROVIDER } from '../ai/ai-provider.module';

/**
 * Converts a natural-language database request into a single MySQL statement.
 *
 * The system prompt enforces:
 *   - output a single SQL statement, no commentary
 *   - prefer non-destructive defaults (nullable, no implicit DROP)
 *   - quote identifiers
 *
 * Validation happens AFTER this step in the query-validator package — the AI
 * does not score risk or recommend execution. It only translates intent into
 * a SQL string the validator can analyze.
 */
@Injectable()
export class NlToSqlService {
  private readonly logger = new Logger(NlToSqlService.name);

  constructor(@Inject(AI_PROVIDER) private readonly provider: AiProvider) {}

  async translate(input: {
    naturalLanguage: string;
    databaseName: string;
    tables: InspectedTable[];
  }): Promise<{ sql: string; intent: string; provider: string; model: string }> {
    if (!this.provider.isConfigured()) {
      throw new Error('AI provider is not configured; cannot translate natural-language input.');
    }

    const schemaBlock = renderSchemaContext(input.databaseName, input.tables);
    const systemPrompt = buildSystemPrompt();
    const userPrompt = `${schemaBlock}\n\nUSER REQUEST:\n${input.naturalLanguage}\n\nReturn ONLY a JSON object: { "intent": "<one-line restatement of what we will do>", "sql": "<single MySQL statement>" }`;

    const response = await this.provider.generate({
      messages: [{ role: 'user', content: userPrompt }],
      systemPrompt,
      jsonMode: true,
      temperature: 0.2,
    });

    const parsed = parseTranslation(response.text);
    return {
      sql: parsed.sql,
      intent: parsed.intent,
      provider: this.provider.kind,
      model: response.model,
    };
  }
}

function buildSystemPrompt(): string {
  return `You translate natural-language database requests into a single MySQL statement.

NON-NEGOTIABLE RULES:
1. Output ONLY a JSON object with two fields: { "intent": "...", "sql": "..." }. No prose, no code fences.
2. The SQL must be a SINGLE statement. No multi-statement scripts.
3. Quote identifiers with backticks (\`table\`.\`column\`).
4. Default new columns to NULLABLE unless the user explicitly asks for NOT NULL with a default.
5. NEVER produce DROP TABLE / TRUNCATE / DELETE / UPDATE without a WHERE unless the user is unambiguously explicit.
6. If the user's intent is ambiguous, pick the MOST CONSERVATIVE interpretation (less destructive, narrower scope).
7. Use only the tables and columns shown in the schema context. If the user references something not present, write the SQL anyway and let the validator catch the mismatch.
8. Do NOT include explanatory comments inside the SQL.

The downstream validator will catch unsafe patterns, oversized datatypes, missing indexes, etc. — focus on producing a SQL string that captures the user's intent literally.`;
}

function renderSchemaContext(database: string, tables: InspectedTable[]): string {
  // Compact schema view — table name + columns + indexes. We trim aggressively
  // to keep the prompt under ~2-3k input tokens even on large schemas.
  const lines: string[] = [`DATABASE: ${database}`, '', 'TABLES:'];
  for (const t of tables) {
    lines.push(`  ${t.tableName} (${t.rowCount ?? '?'} rows)`);
    for (const c of t.columns.slice(0, 30)) {
      const flags: string[] = [];
      if (c.isPrimaryKey) flags.push('PK');
      if (c.isUnique) flags.push('UNIQUE');
      if (!c.isNullable) flags.push('NOT NULL');
      lines.push(`    - ${c.columnName} ${c.columnType}${flags.length ? ' [' + flags.join(',') + ']' : ''}`);
    }
    if (t.columns.length > 30) lines.push(`    ... ${t.columns.length - 30} more columns`);
    if (t.indexes.length > 0) {
      const idx = t.indexes.slice(0, 8).map((i) => `${i.indexName}(${i.columns.map((c) => c.columnName).join(',')})`);
      lines.push(`    indexes: ${idx.join('; ')}`);
    }
  }
  return lines.join('\n');
}

function parseTranslation(text: string): { sql: string; intent: string } {
  const stripped = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  let obj: unknown;
  try {
    obj = JSON.parse(stripped);
  } catch (err) {
    throw new Error(
      `AI returned non-JSON for NL→SQL: ${(err as Error).message}. First 200 chars: ${stripped.substring(0, 200)}`,
    );
  }
  if (!obj || typeof obj !== 'object') throw new Error('NL→SQL response is not a JSON object.');
  const o = obj as Record<string, unknown>;
  const sql = typeof o.sql === 'string' ? o.sql.trim() : '';
  const intent = typeof o.intent === 'string' ? o.intent.trim() : '';
  if (!sql) throw new Error('NL→SQL response missing "sql" field.');
  return { sql, intent: intent || 'Intent not provided by model.' };
}

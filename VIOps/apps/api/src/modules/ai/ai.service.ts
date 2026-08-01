import { BadRequestException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import {
  buildDbaSystemPrompt,
  buildDriftColumnRecommendation,
  buildFindingEnrichmentPrompt,
  parseFindingEnrichmentResponse,
  type AiChatMessage,
  type AiProvider,
} from '@scandrix/ai-providers';
import { loadConfig } from '@scandrix/config';
import type { AiFindingKind, AiProviderKind } from '@scandrix/shared-types';
import { PrismaService } from '../../common/prisma/prisma.service';
import { AI_PROVIDER } from './ai-provider.module';
import { ColumnSampleService } from './column-sample.service';

const MAX_USER_MESSAGE_CHARS = 8000;

@Injectable()
export class AiService {
  private readonly logger = new Logger(AiService.name);
  private readonly providerKind: AiProviderKind;
  private readonly defaultModel: string;
  private readonly maxMessages: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly columnSamples: ColumnSampleService,
    @Inject(AI_PROVIDER) private readonly provider: AiProvider,
  ) {
    const cfg = loadConfig();
    this.providerKind = cfg.AI_PROVIDER;
    this.defaultModel = cfg.AI_DEFAULT_MODEL;
    this.maxMessages = cfg.AI_CONVERSATION_MAX_MESSAGES;
  }

  // ---- Finding enrichment ----------------------------------------------

  /**
   * Returns the most recently stored enrichment for a finding, or null when
   * none exists. Never re-scans the DB or calls the model.
   */
  async getCachedEnrichment(kind: AiFindingKind, findingId: string) {
    return this.prisma.aiRecommendation.findFirst({
      where: { kind, findingId },
      orderBy: { createdAt: 'desc' },
    });
  }

  /**
   * Generates a fresh enrichment, upserts it, and returns the row. Used on
   * first open (no cache) and when the user explicitly clicks Refresh.
   */
  async generateEnrichment(kind: AiFindingKind, findingId: string) {
    const input = await this.loadFindingForEnrichment(kind, findingId);
    const { systemPrompt, userPrompt, promptHash } = buildFindingEnrichmentPrompt(input);

    const dataDriven =
      kind === 'DRIFT' &&
      typeof input.context.column === 'string' &&
      input.columnSamplesResolved === true;

    const model = dataDriven ? 'data-driven' : this.defaultModel;

    if (dataDriven) {
      const summary = buildDriftColumnRecommendation({
        columnName: input.context.column as string,
        category: input.category,
        modelValue: input.context.modelValue,
        dbValue: input.context.dbValue,
        sampleValues: input.columnAllSamples ?? input.columnSamples ?? [],
        maxSampleLength: input.maxSampleLength ?? 0,
        minSampleLength: input.minSampleLength ?? 0,
        meaningfulRowCount: input.meaningfulRowCount ?? 0,
        distinctCount: input.distinctSampleCount ?? 0,
        nullStats: input.nullStats ?? null,
        columnMeta: input.columnMeta ?? null,
      });
      return this.upsertRecommendation({
        kind,
        findingId,
        model,
        promptHash,
        summary,
        saferAlternative: null,
        productionImpact: null,
        notes: null,
        inputTokens: 0,
        outputTokens: 0,
        errorMessage: null,
      });
    }

    if (!this.provider.isConfigured()) {
      throw new BadRequestException(
        `AI provider ${this.providerKind} is not configured. Set the corresponding API key.`,
      );
    }

    try {
      const response = await this.provider.generate({
        messages: [{ role: 'user', content: userPrompt }],
        systemPrompt,
        jsonMode: true,
        temperature: 0.3,
      });
      const parsed = parseFindingEnrichmentResponse(response.text, {
        model: response.model,
        inputTokens: response.usage.inputTokens,
        outputTokens: response.usage.outputTokens,
      });
      return this.upsertRecommendation({
        kind,
        findingId,
        model: response.model,
        promptHash,
        summary: parsed.summary,
        saferAlternative: parsed.saferAlternative,
        productionImpact: parsed.productionImpact,
        notes: parsed.notes,
        inputTokens: parsed.usage.inputTokens,
        outputTokens: parsed.usage.outputTokens,
        errorMessage: null,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'AI enrichment failed.';
      this.logger.warn({ err, kind, findingId }, 'AI enrichment failed');
      return this.upsertRecommendation({
        kind,
        findingId,
        model,
        promptHash,
        summary: '',
        saferAlternative: null,
        productionImpact: null,
        notes: null,
        inputTokens: 0,
        outputTokens: 0,
        errorMessage: message,
      });
    }
  }

  private async upsertRecommendation(data: {
    kind: AiFindingKind;
    findingId: string;
    model: string;
    promptHash: string;
    summary: string;
    saferAlternative: string | null;
    productionImpact: string | null;
    notes: string | null;
    inputTokens: number;
    outputTokens: number;
    errorMessage: string | null;
  }) {
    return this.prisma.aiRecommendation.upsert({
      where: { kind_findingId_model: { kind: data.kind, findingId: data.findingId, model: data.model } },
      create: {
        kind: data.kind,
        findingId: data.findingId,
        provider: this.providerKind,
        model: data.model,
        promptHash: data.promptHash,
        summary: data.summary,
        saferAlternative: data.saferAlternative,
        productionImpact: data.productionImpact,
        notes: data.notes,
        inputTokens: data.inputTokens,
        outputTokens: data.outputTokens,
        errorMessage: data.errorMessage,
      },
      update: {
        promptHash: data.promptHash,
        summary: data.summary,
        saferAlternative: data.saferAlternative,
        productionImpact: data.productionImpact,
        notes: data.notes,
        inputTokens: data.inputTokens,
        outputTokens: data.outputTokens,
        errorMessage: data.errorMessage,
      },
    });
  }

  private async loadFindingForEnrichment(kind: AiFindingKind, findingId: string) {
    if (kind === 'DRIFT') {
      const row = await this.prisma.driftFinding.findUnique({ where: { id: findingId } });
      if (!row) throw new NotFoundException(`Drift finding ${findingId} not found.`);

      let columnSamples: string[] | undefined;
      let columnAllSamples: string[] | undefined;
      let distinctSampleCount: number | undefined;
      let maxSampleLength: number | undefined;
      let minSampleLength: number | undefined;
      let meaningfulRowCount: number | undefined;
      let nullStats: { hasNullValues: boolean; nullCount: number; totalRows: number } | undefined;
      let columnMeta:
        | {
            modelPrimaryKey: boolean;
            modelAutoIncrement: boolean;
            dbPrimaryKey: boolean;
            dbAutoIncrement: boolean;
          }
        | undefined;
      let columnSamplesResolved = false;
      if (row.columnName) {
        const samples = await this.columnSamples.fetchForDriftFinding(findingId);
        if (samples) {
          columnSamplesResolved = true;
          columnSamples = samples.values;
          columnAllSamples = samples.allValues;
          distinctSampleCount = samples.distinctCount;
          maxSampleLength = samples.maxSampleLength;
          minSampleLength = samples.minSampleLength;
          meaningfulRowCount = samples.meaningfulRowCount;
          nullStats = samples.nullStats ?? undefined;
          columnMeta = samples.columnMeta ?? undefined;
        }
      }

      return {
        kind,
        category: row.category,
        severity: row.severity,
        detectorMessage: row.message,
        detectorRecommendation: row.recommendation,
        context: {
          table: row.tableName,
          column: row.columnName,
          index: row.indexName,
          modelName: row.modelName,
          modelValue: row.modelValue,
          dbValue: row.dbValue,
        },
        columnSamples,
        columnAllSamples,
        distinctSampleCount,
        maxSampleLength,
        minSampleLength,
        meaningfulRowCount,
        nullStats,
        columnMeta,
        columnSamplesResolved,
      };
    }
    if (kind === 'QUERY') {
      const row = await this.prisma.queryFinding.findUnique({ where: { id: findingId } });
      if (!row) throw new NotFoundException(`Query finding ${findingId} not found.`);
      return {
        kind,
        category: row.category,
        severity: row.severity,
        detectorMessage: row.message,
        detectorRecommendation: row.recommendation,
        context: {
          file: row.filePath,
          line: row.lineNumber,
          method: row.methodName,
          receiver: row.receiverName,
        },
        snippet: row.snippet ?? row.sqlText ?? undefined,
      };
    }
    // OPTIMIZATION
    const row = await this.prisma.optimizationFinding.findUnique({ where: { id: findingId } });
    if (!row) throw new NotFoundException(`Optimization finding ${findingId} not found.`);
    return {
      kind,
      category: row.category,
      severity: row.severity,
      detectorMessage: row.message,
      detectorRecommendation: row.recommendation,
      context: {
        area: row.area,
        table: row.tableName,
        column: row.columnName,
        index: row.indexName,
        columns: row.columns,
        suggestedSql: row.suggestedSql,
      },
    };
  }

  // ---- Conversation ----------------------------------------------------

  async createConversation(input: {
    scanId?: string | null;
    repositoryId?: string | null;
    title?: string | null;
  }) {
    if (!input.scanId && !input.repositoryId) {
      throw new BadRequestException('Conversation must be scoped to either a scan or a repository.');
    }
    return this.prisma.aiConversation.create({
      data: {
        scanId: input.scanId ?? null,
        repositoryId: input.repositoryId ?? null,
        title: input.title ?? null,
        provider: this.providerKind,
        model: this.defaultModel,
      },
    });
  }

  async getConversation(id: string) {
    const conv = await this.prisma.aiConversation.findUnique({
      where: { id },
      include: { messages: { orderBy: { createdAt: 'asc' } } },
    });
    if (!conv) throw new NotFoundException(`Conversation ${id} not found.`);
    return conv;
  }

  async listConversationsForScan(scanId: string) {
    return this.prisma.aiConversation.findMany({
      where: { scanId },
      orderBy: { createdAt: 'desc' },
    });
  }

  /**
   * Streams an assistant reply for a new user message. Persists the user
   * message immediately, then collects the assistant tokens into a single
   * AiMessage row on completion. Yields incremental text deltas suitable
   * for Server-Sent Events.
   */
  async *streamMessage(opts: {
    conversationId: string;
    userMessage: string;
  }): AsyncIterable<{ event: 'delta' | 'done' | 'error'; data: string }> {
    if (!this.provider.isConfigured()) {
      yield {
        event: 'error',
        data: `AI provider ${this.providerKind} is not configured. Set the corresponding API key.`,
      };
      return;
    }

    const conv = await this.prisma.aiConversation.findUnique({
      where: { id: opts.conversationId },
      include: { messages: { orderBy: { createdAt: 'asc' } } },
    });
    if (!conv) {
      yield { event: 'error', data: 'Conversation not found.' };
      return;
    }
    if (conv.messages.length >= this.maxMessages) {
      yield {
        event: 'error',
        data: `Conversation message cap of ${this.maxMessages} reached. Start a new conversation.`,
      };
      return;
    }
    if (opts.userMessage.length > MAX_USER_MESSAGE_CHARS) {
      yield {
        event: 'error',
        data: `User message exceeds ${MAX_USER_MESSAGE_CHARS} chars.`,
      };
      return;
    }

    // Persist the user turn before invoking the model — the audit trail
    // matters even when the model later errors out.
    await this.prisma.aiMessage.create({
      data: {
        conversationId: conv.id,
        role: 'user',
        content: opts.userMessage,
      },
    });

    const systemPrompt = buildDbaSystemPrompt(await this.buildScanSummary(conv.scanId));
    const history: AiChatMessage[] = conv.messages
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .map((m) => ({
        role: m.role === 'assistant' ? 'assistant' : 'user',
        content: m.content,
      }));
    history.push({ role: 'user', content: opts.userMessage });

    let assistantText = '';
    let usage = { inputTokens: 0, outputTokens: 0 };

    try {
      for await (const chunk of this.provider.generateStream({
        messages: history,
        systemPrompt,
        temperature: 0.4,
      })) {
        if (chunk.delta) {
          assistantText += chunk.delta;
          yield { event: 'delta', data: chunk.delta };
        }
        if (chunk.usage) usage = chunk.usage;
      }

      await this.persistAssistantTurn(conv.id, assistantText, usage, null);
      yield { event: 'done', data: JSON.stringify({ usage }) };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'AI stream failed.';
      this.logger.warn({ err, conversationId: conv.id }, 'AI stream failed mid-flight');
      await this.persistAssistantTurn(conv.id, assistantText, usage, message);
      yield { event: 'error', data: message };
    }
  }

  private async persistAssistantTurn(
    conversationId: string,
    content: string,
    usage: { inputTokens: number; outputTokens: number },
    errorMessage: string | null,
  ): Promise<void> {
    await this.prisma.aiMessage.create({
      data: {
        conversationId,
        role: 'assistant',
        content,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        errorMessage,
      },
    });
    await this.prisma.aiConversation.update({
      where: { id: conversationId },
      data: {
        totalInputTokens: { increment: usage.inputTokens },
        totalOutputTokens: { increment: usage.outputTokens },
      },
    });
  }

  /**
   * Builds a short text summary of the current scan so the assistant has
   * relevant context without us shipping the whole scan tree. Kept compact
   * to limit input tokens.
   */
  private async buildScanSummary(scanId: string | null): Promise<{ scanSummary?: string }> {
    if (!scanId) return {};
    const scan = await this.prisma.scan.findUnique({
      where: { id: scanId },
      include: {
        repository: true,
        services: { select: { id: true, name: true, hasSequelize: true } },
      },
    });
    if (!scan) return {};

    const stats = (scan.stats as Record<string, number> | null) ?? {};
    const driftCount = await this.prisma.driftFinding.count({
      where: { report: { scanId } },
    });
    const queryCount = await this.prisma.queryFinding.count({
      where: { analysis: { scanId } },
    });
    const optCount = await this.prisma.optimizationFinding.count({
      where: { report: { scanId } },
    });

    const summary = [
      `Repository: ${scan.repository.fullName} (branch ${scan.branch})`,
      `Services: ${scan.services.length}`,
      `Models extracted: ${stats.modelsDetected ?? 'unknown'}, columns: ${stats.columnsDetected ?? 'unknown'}`,
      `Findings: ${driftCount} drift, ${queryCount} query, ${optCount} optimization`,
    ].join('\n');
    return { scanSummary: summary };
  }
}

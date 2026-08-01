import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import { IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';
import type { Response } from 'express';
import type { AiFindingKind } from '@scandrix/shared-types';
import { AiService } from './ai.service';

const VALID_KINDS = new Set<AiFindingKind>(['DRIFT', 'QUERY', 'OPTIMIZATION']);

class CreateConversationDto {
  @IsOptional() @IsUUID() scanId?: string;
  @IsOptional() @IsUUID() repositoryId?: string;
  @IsOptional() @IsString() @MaxLength(255) title?: string;
}

class SendMessageDto {
  @IsString() @MinLength(1) @MaxLength(8000) content!: string;
}

@Controller('ai')
export class AiController {
  constructor(private readonly ai: AiService) {}

  /** Read the last stored enrichment. Does not generate or re-scan live data. */
  @Get('recommendations/:kind/:findingId')
  async getCachedRecommendation(
    @Param('kind') kind: string,
    @Param('findingId', new ParseUUIDPipe()) findingId: string,
  ) {
    const normalized = parseFindingKind(kind);
    const row = await this.ai.getCachedEnrichment(normalized, findingId);
    if (!row) {
      throw new NotFoundException(`No AI insight stored for ${normalized} finding ${findingId}.`);
    }
    return formatRecommendation(row);
  }

  /** Generate (or refresh) enrichment and persist the new result. */
  @Post('recommendations/:kind/:findingId')
  @HttpCode(HttpStatus.OK)
  async generateRecommendation(
    @Param('kind') kind: string,
    @Param('findingId', new ParseUUIDPipe()) findingId: string,
  ) {
    const normalized = parseFindingKind(kind);
    const row = await this.ai.generateEnrichment(normalized, findingId);
    return formatRecommendation(row);
  }

  @Get('conversations')
  async list(@Query('scanId', new ParseUUIDPipe()) scanId: string) {
    const items = await this.ai.listConversationsForScan(scanId);
    return {
      items: items.map((c) => ({
        id: c.id,
        scanId: c.scanId,
        repositoryId: c.repositoryId,
        title: c.title,
        provider: c.provider,
        model: c.model,
        totalInputTokens: c.totalInputTokens,
        totalOutputTokens: c.totalOutputTokens,
        createdAt: c.createdAt.toISOString(),
        updatedAt: c.updatedAt.toISOString(),
      })),
      total: items.length,
    };
  }

  @Post('conversations')
  @HttpCode(HttpStatus.CREATED)
  async create(@Body() body: CreateConversationDto) {
    const conv = await this.ai.createConversation(body);
    return {
      id: conv.id,
      scanId: conv.scanId,
      repositoryId: conv.repositoryId,
      title: conv.title,
      provider: conv.provider,
      model: conv.model,
      createdAt: conv.createdAt.toISOString(),
    };
  }

  @Get('conversations/:id')
  async detail(@Param('id', new ParseUUIDPipe()) id: string) {
    const conv = await this.ai.getConversation(id);
    return {
      id: conv.id,
      scanId: conv.scanId,
      repositoryId: conv.repositoryId,
      title: conv.title,
      provider: conv.provider,
      model: conv.model,
      totalInputTokens: conv.totalInputTokens,
      totalOutputTokens: conv.totalOutputTokens,
      createdAt: conv.createdAt.toISOString(),
      updatedAt: conv.updatedAt.toISOString(),
      messages: conv.messages.map((m) => ({
        id: m.id,
        role: m.role,
        content: m.content,
        inputTokens: m.inputTokens,
        outputTokens: m.outputTokens,
        errorMessage: m.errorMessage,
        createdAt: m.createdAt.toISOString(),
      })),
    };
  }

  /**
   * Streams the assistant's reply to a new user message via Server-Sent Events.
   *
   * Why SSE rather than WebSocket: Scandrix is single-user-per-session for now,
   * and SSE works through every load balancer and proxy without sticky-session
   * gymnastics. If we add multi-user collab later, swap to WS — the
   * AiService.streamMessage shape doesn't change.
   */
  @Post('conversations/:id/messages')
  async sendMessage(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: SendMessageDto,
    @Res() res: Response,
  ): Promise<void> {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no'); // disable nginx buffering
    res.flushHeaders?.();

    try {
      for await (const chunk of this.ai.streamMessage({
        conversationId: id,
        userMessage: body.content,
      })) {
        // SSE frame format
        res.write(`event: ${chunk.event}\n`);
        res.write(`data: ${escapeForSse(chunk.data)}\n\n`);
        if (chunk.event === 'done' || chunk.event === 'error') break;
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Stream error';
      res.write(`event: error\n`);
      res.write(`data: ${escapeForSse(message)}\n\n`);
    } finally {
      res.end();
    }
  }
}

function escapeForSse(s: string): string {
  // SSE data lines can't contain raw newlines — split with `data: ` prefix.
  return s.replace(/\n/g, '\\n');
}

function parseFindingKind(kind: string): AiFindingKind {
  const normalized = kind.toUpperCase() as AiFindingKind;
  if (!VALID_KINDS.has(normalized)) {
    throw new BadRequestException(`kind must be one of: ${[...VALID_KINDS].join(', ')}`);
  }
  return normalized;
}

function formatRecommendation(row: {
  id: string;
  kind: AiFindingKind;
  findingId: string;
  provider: string;
  model: string;
  summary: string;
  saferAlternative: string | null;
  productionImpact: string | null;
  notes: string | null;
  inputTokens: number;
  outputTokens: number;
  errorMessage: string | null;
  createdAt: Date;
}) {
  return {
    id: row.id,
    kind: row.kind,
    findingId: row.findingId,
    provider: row.provider,
    model: row.model,
    summary: row.summary,
    saferAlternative: row.saferAlternative,
    productionImpact: row.productionImpact,
    notes: row.notes,
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    errorMessage: row.errorMessage,
    createdAt: row.createdAt.toISOString(),
  };
}

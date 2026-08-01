import type { AiProviderKind } from '@scandrix/shared-types';

export type AiMessageRole = 'user' | 'assistant';

export interface AiChatMessage {
  role: AiMessageRole;
  content: string;
}

export interface AiGenerateRequest {
  /** Conversation turns. System prompt is passed separately for providers that distinguish. */
  messages: AiChatMessage[];
  systemPrompt?: string;
  /** Model identifier. Falls back to provider default if absent. */
  model?: string;
  maxOutputTokens?: number;
  temperature?: number;
  /** When true, return JSON-formatted text (provider sets responseMimeType if supported). */
  jsonMode?: boolean;
}

export interface AiTokenUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface AiGenerateResponse {
  text: string;
  usage: AiTokenUsage;
  model: string;
  provider: AiProviderKind;
}

export interface AiStreamChunk {
  /** Incremental text delta. Empty string for usage-only / control chunks. */
  delta: string;
  /** Final usage emitted on the last chunk only; null otherwise. */
  usage: AiTokenUsage | null;
  /** True only on the final chunk. */
  done: boolean;
}

export interface AiProviderConfig {
  apiKey: string;
  defaultModel: string;
  maxOutputTokens: number;
}

/**
 * Pluggable AI provider. Phase 5 ships a Gemini implementation; Claude and
 * OpenAI exist as stub adapters that throw "not configured" at call time.
 *
 * The interface is intentionally narrow: text-in, text-out, with optional
 * streaming. JSON mode is a hint, not a guarantee — callers must validate
 * the response shape.
 */
export interface AiProvider {
  readonly kind: AiProviderKind;
  readonly defaultModel: string;

  generate(req: AiGenerateRequest): Promise<AiGenerateResponse>;
  generateStream(req: AiGenerateRequest): AsyncIterable<AiStreamChunk>;

  /** Cheap connectivity check used by the API health route. */
  isConfigured(): boolean;
}

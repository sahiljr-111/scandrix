import type { ISODateString, UUID } from './common.types.js';

export type AiFindingKind = 'DRIFT' | 'QUERY' | 'OPTIMIZATION';

export type AiProviderKind = 'GEMINI' | 'CLAUDE' | 'OPENAI';

export type AiMessageRole = 'user' | 'assistant' | 'system';

export interface AiRecommendationRecord {
  id: UUID;
  kind: AiFindingKind;
  findingId: UUID;
  provider: AiProviderKind;
  model: string;
  promptHash: string;
  summary: string;
  saferAlternative: string | null;
  productionImpact: string | null;
  notes: string | null;
  inputTokens: number;
  outputTokens: number;
  errorMessage: string | null;
  createdAt: ISODateString;
}

export interface AiConversationRecord {
  id: UUID;
  scanId: UUID | null;
  repositoryId: UUID | null;
  title: string | null;
  provider: AiProviderKind;
  model: string;
  totalInputTokens: number;
  totalOutputTokens: number;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export interface AiMessageRecord {
  id: UUID;
  conversationId: UUID;
  role: AiMessageRole;
  content: string;
  inputTokens: number;
  outputTokens: number;
  errorMessage: string | null;
  createdAt: ISODateString;
}

/** Structured AI response shape — what the provider returns for finding enrichment. */
export interface AiEnrichmentResult {
  summary: string;
  saferAlternative: string | null;
  productionImpact: string | null;
  notes: string | null;
  usage: {
    inputTokens: number;
    outputTokens: number;
  };
  model: string;
}

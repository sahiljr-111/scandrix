import type { AiProviderKind } from '@scandrix/shared-types';
import type { AiProvider } from './provider.interface.js';
import { GeminiProvider } from './providers/gemini.provider.js';
import { OpenAiProvider } from './providers/openai.provider.js';
import { StubProvider } from './providers/stub.provider.js';

export interface CreateAiProviderOptions {
  kind: AiProviderKind;
  defaultModel: string;
  maxOutputTokens: number;
  apiKeys: {
    gemini?: string;
    anthropic?: string;
    openai?: string;
  };
  /** Optional override for the OpenAI-compatible API base URL. */
  openaiBaseUrl?: string;
}

export function createAiProvider(opts: CreateAiProviderOptions): AiProvider {
  switch (opts.kind) {
    case 'GEMINI':
      return new GeminiProvider({
        apiKey: opts.apiKeys.gemini ?? '',
        defaultModel: opts.defaultModel,
        maxOutputTokens: opts.maxOutputTokens,
      });
    case 'OPENAI':
      return new OpenAiProvider({
        apiKey: opts.apiKeys.openai ?? '',
        defaultModel: opts.defaultModel,
        maxOutputTokens: opts.maxOutputTokens,
        baseUrl: opts.openaiBaseUrl,
      });
    case 'CLAUDE':
      // Stub until @anthropic-ai/sdk adapter lands. Same interface, swap-in change.
      return new StubProvider('CLAUDE', opts.defaultModel);
  }
}

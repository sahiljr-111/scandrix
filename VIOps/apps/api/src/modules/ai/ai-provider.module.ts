import { Global, Module } from '@nestjs/common';
import { loadConfig } from '@scandrix/config';
import { createAiProvider, type AiProvider } from '@scandrix/ai-providers';

export const AI_PROVIDER = Symbol('AI_PROVIDER');

@Global()
@Module({
  providers: [
    {
      provide: AI_PROVIDER,
      useFactory: (): AiProvider => {
        const cfg = loadConfig();
        return createAiProvider({
          kind: cfg.AI_PROVIDER,
          defaultModel: cfg.AI_DEFAULT_MODEL,
          maxOutputTokens: cfg.AI_MAX_OUTPUT_TOKENS,
          apiKeys: {
            gemini: cfg.GEMINI_API_KEY,
            anthropic: cfg.ANTHROPIC_API_KEY,
            openai: cfg.OPENAI_API_KEY,
          },
          openaiBaseUrl: cfg.OPENAI_BASE_URL,
        });
      },
    },
  ],
  exports: [AI_PROVIDER],
})
export class AiProviderModule {}

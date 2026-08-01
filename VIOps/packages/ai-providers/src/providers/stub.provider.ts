import type { AiProviderKind } from '@scandrix/shared-types';
import type {
  AiGenerateRequest,
  AiGenerateResponse,
  AiProvider,
  AiStreamChunk,
} from '../provider.interface.js';

/**
 * Stub provider used for kinds that aren't wired yet (Claude, OpenAI).
 * Throws at call time so callers see a clear "not configured" error instead
 * of a silent fallback.
 *
 * Swap with a real implementation when those providers are added — the
 * AiProvider interface stays the same.
 */
export class StubProvider implements AiProvider {
  readonly defaultModel: string;
  constructor(public readonly kind: AiProviderKind, defaultModel: string) {
    this.defaultModel = defaultModel;
  }

  isConfigured(): boolean {
    return false;
  }

  async generate(_req: AiGenerateRequest): Promise<AiGenerateResponse> {
    void _req;
    throw new Error(
      `AI provider ${this.kind} is not wired in this build. Set AI_PROVIDER=GEMINI or add the adapter.`,
    );
  }

  async *generateStream(_req: AiGenerateRequest): AsyncIterable<AiStreamChunk> {
    void _req;
    throw new Error(
      `AI provider ${this.kind} is not wired in this build. Set AI_PROVIDER=GEMINI or add the adapter.`,
    );
  }
}

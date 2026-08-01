import { GoogleGenAI } from '@google/genai';
import type {
  AiGenerateRequest,
  AiGenerateResponse,
  AiProvider,
  AiProviderConfig,
  AiStreamChunk,
  AiTokenUsage,
} from '../provider.interface.js';

/**
 * Google Gemini provider. Uses the unified `@google/genai` SDK.
 *
 * Notes for Scandrix:
 *   - Default model is `gemini-2.0-flash` (free tier, fast). Override with
 *     AI_DEFAULT_MODEL env or per-request `model`.
 *   - The provider is read-only: it only generates text. It never receives
 *     credentials, never executes SQL.
 *   - System prompt is passed via `systemInstruction` so the safety contract
 *     ("never auto-execute, always recommend human review") is enforced
 *     server-side, not in the user-controlled turn.
 */
export class GeminiProvider implements AiProvider {
  readonly kind = 'GEMINI' as const;
  readonly defaultModel: string;
  private readonly client: GoogleGenAI | null;
  private readonly maxOutputTokens: number;

  constructor(config: AiProviderConfig | { apiKey?: string; defaultModel: string; maxOutputTokens: number }) {
    this.defaultModel = config.defaultModel;
    this.maxOutputTokens = config.maxOutputTokens;
    this.client = config.apiKey ? new GoogleGenAI({ apiKey: config.apiKey }) : null;
  }

  isConfigured(): boolean {
    return this.client !== null;
  }

  async generate(req: AiGenerateRequest): Promise<AiGenerateResponse> {
    this.assertConfigured();
    const model = req.model ?? this.defaultModel;
    const response = await this.client!.models.generateContent({
      model,
      contents: this.buildContents(req),
      config: this.buildConfig(req),
    });

    const text = response.text ?? '';
    return {
      text,
      usage: this.readUsage(response),
      model,
      provider: this.kind,
    };
  }

  async *generateStream(req: AiGenerateRequest): AsyncIterable<AiStreamChunk> {
    this.assertConfigured();
    const model = req.model ?? this.defaultModel;
    const stream = await this.client!.models.generateContentStream({
      model,
      contents: this.buildContents(req),
      config: this.buildConfig(req),
    });

    // Track usage from the last chunk that carries it; some SDK versions only
    // populate `usageMetadata` on the terminal response.
    let lastUsage: AiTokenUsage = { inputTokens: 0, outputTokens: 0 };

    for await (const chunk of stream) {
      const delta = chunk.text ?? '';
      const usage = this.readUsage(chunk);
      if (usage.inputTokens > 0 || usage.outputTokens > 0) lastUsage = usage;
      yield { delta, usage: null, done: false };
    }

    yield { delta: '', usage: lastUsage, done: true };
  }

  // ---- internals -------------------------------------------------------

  private assertConfigured(): void {
    if (!this.client) {
      throw new Error('Gemini provider is not configured. Set GEMINI_API_KEY in .env.');
    }
  }

  private buildContents(req: AiGenerateRequest): Array<{ role: 'user' | 'model'; parts: { text: string }[] }> {
    // Gemini uses 'model' for the assistant role. Map roles accordingly.
    return req.messages.map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.content }],
    }));
  }

  private buildConfig(req: AiGenerateRequest): {
    maxOutputTokens: number;
    temperature?: number;
    responseMimeType?: string;
    systemInstruction?: { parts: { text: string }[] };
  } {
    const cfg: ReturnType<GeminiProvider['buildConfig']> = {
      maxOutputTokens: req.maxOutputTokens ?? this.maxOutputTokens,
    };
    if (typeof req.temperature === 'number') cfg.temperature = req.temperature;
    if (req.jsonMode) cfg.responseMimeType = 'application/json';
    if (req.systemPrompt && req.systemPrompt.length > 0) {
      cfg.systemInstruction = { parts: [{ text: req.systemPrompt }] };
    }
    return cfg;
  }

  private readUsage(resp: { usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number } }): AiTokenUsage {
    const u = resp.usageMetadata;
    return {
      inputTokens: u?.promptTokenCount ?? 0,
      outputTokens: u?.candidatesTokenCount ?? 0,
    };
  }
}

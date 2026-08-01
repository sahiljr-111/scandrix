import type {
  AiGenerateRequest,
  AiGenerateResponse,
  AiProvider,
  AiStreamChunk,
  AiTokenUsage,
} from '../provider.interface.js';

const DEFAULT_BASE_URL = 'https://api.openai.com/v1';

export interface OpenAiProviderConfig {
  apiKey?: string;
  defaultModel: string;
  maxOutputTokens: number;
  /**
   * Override the API base URL to use any OpenAI-compatible endpoint
   * (OpenRouter, GitHub Models, Groq, a local proxy, etc.). Defaults to
   * the official OpenAI API.
   */
  baseUrl?: string;
}

interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

interface ChatCompletionResponse {
  choices?: Array<{ message?: { content?: string | null } }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

interface ChatCompletionChunk {
  choices?: Array<{ delta?: { content?: string | null } }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number } | null;
}

/**
 * OpenAI (and OpenAI-compatible) provider. Talks to the Chat Completions API
 * over plain `fetch` — no SDK dependency, so it works in Node 20+ as-is and
 * against any compatible endpoint via `baseUrl`.
 *
 * Read-only, same contract as the Gemini provider: text in, text out. Never
 * receives credentials, never executes SQL. The system prompt is sent as the
 * leading `system` message so the safety contract is server-controlled.
 */
export class OpenAiProvider implements AiProvider {
  readonly kind = 'OPENAI' as const;
  readonly defaultModel: string;
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly maxOutputTokens: number;

  constructor(config: OpenAiProviderConfig) {
    this.defaultModel = config.defaultModel;
    this.maxOutputTokens = config.maxOutputTokens;
    this.apiKey = config.apiKey ?? '';
    this.baseUrl = (config.baseUrl && config.baseUrl.length > 0 ? config.baseUrl : DEFAULT_BASE_URL).replace(
      /\/+$/,
      '',
    );
  }

  isConfigured(): boolean {
    return this.apiKey.length > 0;
  }

  async generate(req: AiGenerateRequest): Promise<AiGenerateResponse> {
    this.assertConfigured();
    const model = req.model ?? this.defaultModel;
    const res = await fetch(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify(this.buildBody(req, model, false)),
    });
    if (!res.ok) {
      throw new Error(`OpenAI request failed (${res.status}): ${await safeBody(res)}`);
    }
    const json = (await res.json()) as ChatCompletionResponse;
    return {
      text: json.choices?.[0]?.message?.content ?? '',
      usage: {
        inputTokens: json.usage?.prompt_tokens ?? 0,
        outputTokens: json.usage?.completion_tokens ?? 0,
      },
      model,
      provider: this.kind,
    };
  }

  async *generateStream(req: AiGenerateRequest): AsyncIterable<AiStreamChunk> {
    this.assertConfigured();
    const model = req.model ?? this.defaultModel;
    const res = await fetch(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify(this.buildBody(req, model, true)),
    });
    if (!res.ok || !res.body) {
      throw new Error(`OpenAI stream failed (${res.status}): ${await safeBody(res)}`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let usage: AiTokenUsage = { inputTokens: 0, outputTokens: 0 };

    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        // SSE frames are separated by newlines; keep the trailing partial line.
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data:')) continue;
          const data = trimmed.slice(5).trim();
          if (data === '' || data === '[DONE]') continue;
          let chunk: ChatCompletionChunk;
          try {
            chunk = JSON.parse(data) as ChatCompletionChunk;
          } catch {
            continue; // ignore malformed partial frame
          }
          if (chunk.usage) {
            usage = {
              inputTokens: chunk.usage.prompt_tokens ?? 0,
              outputTokens: chunk.usage.completion_tokens ?? 0,
            };
          }
          const delta = chunk.choices?.[0]?.delta?.content ?? '';
          if (delta) yield { delta, usage: null, done: false };
        }
      }
    } finally {
      reader.releaseLock();
    }

    yield { delta: '', usage, done: true };
  }

  // ---- internals -------------------------------------------------------

  private assertConfigured(): void {
    if (!this.isConfigured()) {
      throw new Error('OpenAI provider is not configured. Set OPENAI_API_KEY in .env.');
    }
  }

  private headers(): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${this.apiKey}`,
    };
  }

  private buildBody(
    req: AiGenerateRequest,
    model: string,
    stream: boolean,
  ): Record<string, unknown> {
    const messages: ChatMessage[] = [];
    if (req.systemPrompt && req.systemPrompt.length > 0) {
      messages.push({ role: 'system', content: req.systemPrompt });
    }
    for (const m of req.messages) {
      messages.push({ role: m.role, content: m.content });
    }

    const body: Record<string, unknown> = {
      model,
      messages,
      max_tokens: req.maxOutputTokens ?? this.maxOutputTokens,
      stream,
    };
    if (typeof req.temperature === 'number') body.temperature = req.temperature;
    if (req.jsonMode) body.response_format = { type: 'json_object' };
    // Ask the API to emit a final usage frame on the stream (OpenAI + most
    // compatible servers honor this; ignored by those that don't).
    if (stream) body.stream_options = { include_usage: true };
    return body;
  }
}

async function safeBody(res: Response): Promise<string> {
  try {
    return (await res.text()) || res.statusText;
  } catch {
    return res.statusText;
  }
}

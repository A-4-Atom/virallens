import { config } from '../config.js';
import { withRetry } from './retry.js';
import type {
  EmbeddingProvider,
  LLMProvider,
  StreamChatParams,
} from './types.js';

function requireOpenAIKey(): string {
  if (!config.OPENAI_API_KEY) {
    throw new Error('OPENAI_API_KEY is not configured');
  }
  return config.OPENAI_API_KEY;
}

export class OpenAICompatibleLLMProvider implements LLMProvider {
  readonly name = 'openai';

  constructor(
    private readonly apiKey: string = requireOpenAIKey(),
    private readonly baseUrl: string = config.OPENAI_BASE_URL.replace(/\/$/, ''),
    private readonly model: string = config.OPENAI_CHAT_MODEL
  ) {}

  async *streamChat(params: StreamChatParams): AsyncIterable<string> {
    const response = await withRetry(
      async () => {
        const res = await fetch(`${this.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${this.apiKey}`,
          },
          body: JSON.stringify({
            model: this.model,
            temperature: 0.1,
            stream: true,
            messages: [
              { role: 'system', content: params.systemPrompt },
              ...params.messages,
            ],
          }),
        });
        if (!res.ok) {
          const text = await res.text();
          const err = new Error(`OpenAI chat error (${res.status}): ${text}`);
          (err as Error & { status?: number }).status = res.status;
          throw err;
        }
        return res;
      },
      { label: 'openai.streamChat' }
    );

    if (!response.body) return;
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const payload = trimmed.slice(5).trim();
        if (payload === '[DONE]') return;
        try {
          const parsed = JSON.parse(payload) as {
            choices?: Array<{ delta?: { content?: string } }>;
          };
          const token = parsed.choices?.[0]?.delta?.content;
          if (token) yield token;
        } catch {
          // Ignore malformed partial SSE frames
        }
      }
    }
  }
}

export class OpenAIEmbeddingProvider implements EmbeddingProvider {
  readonly name = 'openai';
  readonly dimensions: number;

  constructor(
    private readonly apiKey: string = requireOpenAIKey(),
    private readonly baseUrl: string = config.OPENAI_BASE_URL.replace(/\/$/, ''),
    private readonly model: string = config.OPENAI_EMBEDDING_MODEL,
    dimensions: number = config.EMBEDDING_DIMENSIONS
  ) {
    this.dimensions = dimensions;
  }

  private async requestEmbeddings(inputs: string[]): Promise<number[][]> {
    const res = await withRetry(
      async () => {
        const r = await fetch(`${this.baseUrl}/embeddings`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${this.apiKey}`,
          },
          body: JSON.stringify({
            model: this.model,
            input: inputs,
            dimensions: this.dimensions,
          }),
        });
        if (!r.ok) {
          const text = await r.text();
          const err = new Error(`OpenAI embedding error (${r.status}): ${text}`);
          (err as Error & { status?: number }).status = r.status;
          throw err;
        }
        return r;
      },
      { label: 'openai.embeddings' }
    );

    const json = (await res.json()) as {
      data: Array<{ index: number; embedding: number[] }>;
    };
    return json.data
      .sort((a, b) => a.index - b.index)
      .map((item) => item.embedding);
  }

  async embedDocuments(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];
    const batchSize = 32;
    const result: number[][] = [];
    for (let i = 0; i < texts.length; i += batchSize) {
      const batch = texts.slice(i, i + batchSize);
      const vecs = await this.requestEmbeddings(batch);
      result.push(...vecs);
    }
    return result;
  }

  async embedQuery(text: string): Promise<number[]> {
    const [vec] = await this.requestEmbeddings([text]);
    return vec;
  }
}

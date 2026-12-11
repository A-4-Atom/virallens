import { GoogleGenAI } from '@google/genai';
import { config } from '../config.js';
import { withRetry } from './retry.js';
import type {
  EmbeddingProvider,
  LLMProvider,
  StreamChatParams,
} from './types.js';

function requireGeminiKey(): string {
  if (!config.GEMINI_API_KEY) {
    throw new Error('GEMINI_API_KEY is not configured');
  }
  return config.GEMINI_API_KEY;
}

const DEFAULT_CHAT_FALLBACKS = [
  'gemini-3.6-flash',
  'gemini-3.5-flash-lite',
  'gemini-3.8-flash',
  'gemini-flash-lite-latest',
  'gemini-4-hydrogen',
];

export class GeminiLLMProvider implements LLMProvider {
  readonly name = 'gemini';
  private client: GoogleGenAI;
  private modelCandidates: string[];

  constructor(
    apiKey: string = requireGeminiKey(),
    model: string = config.GEMINI_CHAT_MODEL
  ) {
    this.client = new GoogleGenAI({ apiKey });
    this.modelCandidates = Array.from(
      new Set([model, ...DEFAULT_CHAT_FALLBACKS])
    );
  }

  async *streamChat(params: StreamChatParams): AsyncIterable<string> {
    const contents = params.messages.map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.content }],
    }));

    let lastError: unknown;

    for (const model of this.modelCandidates) {
      try {
        const stream = await withRetry(
          () =>
            this.client.models.generateContentStream({
              model,
              contents,
              config: {
                systemInstruction: params.systemPrompt,
                temperature: 0.1,
                abortSignal: AbortSignal.timeout(25_000),
              },
            }),
          { label: `gemini.streamChat(${model})`, maxAttempts: 2, baseDelayMs: 600 }
        );

        let yieldedAny = false;
        for await (const chunk of stream) {
          if (chunk.text) {
            yieldedAny = true;
            yield chunk.text;
          }
        }
        if (yieldedAny) {
          return;
        }
        throw new Error(`Model ${model} returned an empty stream`);
      } catch (err) {
        lastError = err;
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(
          `[gemini] Chat model ${model} failed (${msg.slice(0, 180)}); trying fallback if available`
        );
      }
    }

    throw lastError instanceof Error
      ? lastError
      : new Error('All Gemini chat models failed');
  }
}

export class GeminiEmbeddingProvider implements EmbeddingProvider {
  readonly name = 'gemini';
  readonly dimensions: number;
  private client: GoogleGenAI;

  constructor(
    apiKey: string = requireGeminiKey(),
    private readonly model: string = config.GEMINI_EMBEDDING_MODEL,
    dimensions: number = config.EMBEDDING_DIMENSIONS
  ) {
    this.client = new GoogleGenAI({ apiKey });
    this.dimensions = dimensions;
  }

  async embedDocuments(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];
    const batchSize = 16;
    const allVectors: number[][] = [];

    for (let i = 0; i < texts.length; i += batchSize) {
      const batch = texts.slice(i, i + batchSize);
      const res = await withRetry(
        () =>
          this.client.models.embedContent({
            model: this.model,
            contents: batch,
            config: {
              outputDimensionality: this.dimensions,
              taskType: 'RETRIEVAL_DOCUMENT',
              abortSignal: AbortSignal.timeout(25_000),
            },
          }),
        { label: 'gemini.embedDocuments' }
      );

      const embeddings = res.embeddings ?? [];
      if (embeddings.length !== batch.length) {
        throw new Error(
          `Expected ${batch.length} embeddings from Gemini, got ${embeddings.length}`
        );
      }

      for (const emb of embeddings) {
        if (!emb.values || emb.values.length !== this.dimensions) {
          throw new Error('Unexpected embedding vector dimensionality');
        }
        allVectors.push(emb.values);
      }
    }

    return allVectors;
  }

  async embedQuery(text: string): Promise<number[]> {
    const res = await withRetry(
      () =>
        this.client.models.embedContent({
          model: this.model,
          contents: text,
          config: {
            outputDimensionality: this.dimensions,
            taskType: 'RETRIEVAL_QUERY',
            abortSignal: AbortSignal.timeout(15_000),
          },
        }),
      { label: 'gemini.embedQuery' }
    );

    const vec = res.embeddings?.[0]?.values;
    if (!vec || vec.length !== this.dimensions) {
      throw new Error('Failed to generate query embedding');
    }
    return vec;
  }
}

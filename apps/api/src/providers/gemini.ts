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

export class GeminiLLMProvider implements LLMProvider {
  readonly name = 'gemini';
  private client: GoogleGenAI;

  constructor(
    apiKey: string = requireGeminiKey(),
    private readonly model: string = config.GEMINI_CHAT_MODEL
  ) {
    this.client = new GoogleGenAI({ apiKey });
  }

  async *streamChat(params: StreamChatParams): AsyncIterable<string> {
    const contents = params.messages.map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.content }],
    }));

    const isGemini4 = this.model.includes('gemini-4');

    const stream = await withRetry(
      () =>
        this.client.models.generateContentStream({
          model: this.model,
          contents,
          config: {
            systemInstruction: params.systemPrompt,
            temperature: 0.1,
            ...(isGemini4
              ? { thinkingConfig: { thinkingLevel: 'LOW' as const } }
              : {}),
          },
        }),
      { label: 'gemini.streamChat' }
    );

    for await (const chunk of stream) {
      if (chunk.text) {
        yield chunk.text;
      }
    }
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

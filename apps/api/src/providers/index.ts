import { config } from '../config.js';
import { GeminiEmbeddingProvider, GeminiLLMProvider } from './gemini.js';
import {
  OpenAICompatibleLLMProvider,
  OpenAIEmbeddingProvider,
} from './openai.js';
import type { EmbeddingProvider, LLMProvider } from './types.js';

export function createLLMProvider(): LLMProvider {
  if (config.LLM_PROVIDER === 'openai') {
    return new OpenAICompatibleLLMProvider();
  }
  return new GeminiLLMProvider();
}

export function createEmbeddingProvider(): EmbeddingProvider {
  if (config.EMBEDDING_PROVIDER === 'openai') {
    return new OpenAIEmbeddingProvider();
  }
  return new GeminiEmbeddingProvider();
}

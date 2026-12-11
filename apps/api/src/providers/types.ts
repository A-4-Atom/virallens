export interface ChatMessageInput {
  role: 'user' | 'assistant';
  content: string;
}

export interface StreamChatParams {
  systemPrompt: string;
  messages: ChatMessageInput[];
}

export interface LLMProvider {
  readonly name: string;
  streamChat(params: StreamChatParams): AsyncIterable<string>;
}

export interface EmbeddingProvider {
  readonly name: string;
  readonly dimensions: number;
  embedDocuments(texts: string[]): Promise<number[][]>;
  embedQuery(text: string): Promise<number[]>;
}

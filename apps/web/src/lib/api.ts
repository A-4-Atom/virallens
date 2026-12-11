export const API_URL =
  process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000';

export interface User {
  id: string;
  email: string;
}

export interface DocumentVersion {
  id: string;
  documentId: string;
  versionNumber: number;
  originalFilename: string;
  mimeType: string;
  fileSize: number;
  status: 'processing' | 'ready' | 'failed';
  isCurrent: boolean;
  pageCount: number | null;
  chunkCount: number;
  error: string | null;
  createdAt: string;
}

export interface DocumentItem {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  currentVersion: DocumentVersion | null;
  latestVersion: DocumentVersion | null;
  versions: DocumentVersion[];
}

export interface VerifiedCitation {
  sourceId: string;
  documentId: string;
  documentName: string;
  versionNumber: number;
  pageStart: number;
  pageEnd: number;
  snippet: string;
  deleted?: boolean;
}

export interface Conversation {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  citations: VerifiedCitation[];
  refused: boolean;
  createdAt: string;
}

async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, {
    ...init,
    credentials: 'include',
    headers: {
      ...(init.body instanceof FormData
        ? {}
        : { 'Content-Type': 'application/json' }),
      ...(init.headers || {}),
    },
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(
      typeof data.error === 'string' ? data.error : `Request failed (${res.status})`
    );
  }
  return data as T;
}

export async function register(email: string, password: string): Promise<User> {
  const data = await apiFetch<{ user: User }>('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  });
  return data.user;
}

export async function login(email: string, password: string): Promise<User> {
  const data = await apiFetch<{ user: User }>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  });
  return data.user;
}

export async function logout(): Promise<void> {
  await apiFetch('/api/auth/logout', { method: 'POST' });
}

export async function getMe(): Promise<User | null> {
  try {
    const data = await apiFetch<{ user: User }>('/api/auth/me');
    return data.user;
  } catch {
    return null;
  }
}

export async function listDocuments(): Promise<DocumentItem[]> {
  const data = await apiFetch<{ documents: DocumentItem[] }>('/api/documents');
  return data.documents;
}

export async function uploadDocument(
  file: File,
  documentId?: string
): Promise<{ documentId: string; version: DocumentVersion }> {
  const form = new FormData();
  form.append('file', file);
  if (documentId) {
    form.append('documentId', documentId);
  }
  return apiFetch<{ documentId: string; version: DocumentVersion }>(
    documentId ? `/api/documents/${documentId}/versions` : '/api/documents',
    {
      method: 'POST',
      body: form,
    }
  );
}

export async function deleteDocument(id: string): Promise<void> {
  await apiFetch(`/api/documents/${id}`, { method: 'DELETE' });
}

export async function listConversations(): Promise<Conversation[]> {
  const data = await apiFetch<{ conversations: Conversation[] }>(
    '/api/chat/conversations'
  );
  return data.conversations;
}

export async function createConversation(title?: string): Promise<Conversation> {
  const data = await apiFetch<{ conversation: Conversation }>(
    '/api/chat/conversations',
    {
      method: 'POST',
      body: JSON.stringify(title ? { title } : {}),
    }
  );
  return data.conversation;
}

export async function getConversation(id: string): Promise<{
  conversation: Conversation;
  messages: ChatMessage[];
}> {
  return apiFetch(`/api/chat/conversations/${id}`);
}

export async function deleteConversation(id: string): Promise<void> {
  await apiFetch(`/api/chat/conversations/${id}`, { method: 'DELETE' });
}

export async function streamQuestion(
  conversationId: string,
  question: string,
  handlers: {
    onStatus?: (stage: 'retrieving' | 'generating') => void;
    onToken?: (text: string) => void;
    onDone?: (result: {
      messageId: string;
      content: string;
      citations: VerifiedCitation[];
      refused: boolean;
    }) => void;
    onError?: (error: string) => void;
  }
): Promise<void> {
  const res = await fetch(
    `${API_URL}/api/chat/conversations/${conversationId}/messages`,
    {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question }),
      signal: AbortSignal.timeout(90_000),
    }
  );

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody.error || `Request failed (${res.status})`);
  }

  if (!res.body) {
    throw new Error('Streaming response body is empty');
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const dispatchEvent = (rawBlock: string) => {
    const lines = rawBlock.split('\n');
    let eventName = 'message';
    const dataLines: string[] = [];

    for (const line of lines) {
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trim());
      }
    }

    if (dataLines.length === 0) return;
    const payload = JSON.parse(dataLines.join('\n'));

    if (eventName === 'status') {
      handlers.onStatus?.(payload.stage);
    } else if (eventName === 'token') {
      handlers.onToken?.(payload.text);
    } else if (eventName === 'done') {
      handlers.onDone?.(payload);
    } else if (eventName === 'error') {
      handlers.onError?.(payload.error || 'Unknown error');
    }
  };

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const blocks = buffer.split('\n\n');
    buffer = blocks.pop() ?? '';
    for (const block of blocks) {
      if (block.trim()) {
        dispatchEvent(block);
      }
    }
  }

  if (buffer.trim()) {
    dispatchEvent(buffer);
  }
}

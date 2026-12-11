import type pg from 'pg';
import type {
  ChatMessageInput,
  EmbeddingProvider,
  LLMProvider,
} from '../providers/types.js';
import {
  verifyAndResolveCitations,
  type VerifiedCitation,
} from './citations.js';
import {
  buildGroundedUserPrompt,
  NOT_FOUND_RESPONSE,
  RAG_SYSTEM_PROMPT,
} from './prompt.js';
import { retrieveForUser } from './retriever.js';

export interface ChatTurnResult {
  messageId: string;
  content: string;
  citations: VerifiedCitation[];
  refused: boolean;
}

export async function runGroundedChatTurn(params: {
  db: pg.Pool;
  llmProvider: LLMProvider;
  embeddingProvider: EmbeddingProvider;
  userId: string;
  conversationId: string;
  question: string;
  onStatus?: (stage: 'retrieving' | 'generating') => void;
  onToken?: (text: string) => void;
}): Promise<ChatTurnResult> {
  const { db, llmProvider, embeddingProvider, userId, conversationId, question } =
    params;

  // Verify conversation belongs to authenticated user
  const convRes = await db.query<{ id: string; title: string }>(
    `SELECT id, title
     FROM conversations
     WHERE id = $1 AND user_id = $2`,
    [conversationId, userId]
  );
  if (!convRes.rowCount || convRes.rowCount === 0) {
    throw new Error('Conversation not found');
  }

  // Persist user message first
  await db.query(
    `INSERT INTO messages (conversation_id, user_id, role, content)
     VALUES ($1, $2, 'user', $3)`,
    [conversationId, userId, question]
  );

  // Auto-title conversation on first question
  if (convRes.rows[0].title === 'New Chat') {
    const shortTitle =
      question.length > 60 ? question.slice(0, 57).trimEnd() + '...' : question;
    await db.query(
      `UPDATE conversations
       SET title = $3, updated_at = NOW()
       WHERE id = $1 AND user_id = $2`,
      [conversationId, userId, shortTitle]
    );
  } else {
    await db.query(
      `UPDATE conversations
       SET updated_at = NOW()
       WHERE id = $1 AND user_id = $2`,
      [conversationId, userId]
    );
  }

  params.onStatus?.('retrieving');

  // Check if user even has any ready documents first
  const readyCheck = await db.query<{ count: string }>(
    `SELECT COUNT(*)::text AS count
     FROM document_versions
     WHERE user_id = $1 AND is_current = TRUE AND status = 'ready'`,
    [userId]
  );
  const readyCount = Number(readyCheck.rows[0]?.count ?? '0');

  let finalContent = NOT_FOUND_RESPONSE;
  let finalCitations: VerifiedCitation[] = [];
  let refused = true;

  if (readyCount > 0) {
    const retrieval = await retrieveForUser(
      db,
      embeddingProvider,
      userId,
      question
    );

    if (retrieval.confident && retrieval.chunks.length > 0) {
      params.onStatus?.('generating');

      // Include last few turns for conversational continuity (user-scoped)
      const historyRes = await db.query<{ role: 'user' | 'assistant'; content: string }>(
        `SELECT role, content
         FROM messages
         WHERE conversation_id = $1 AND user_id = $2
         ORDER BY created_at DESC
         LIMIT 7`,
        [conversationId, userId]
      );

      // Reverse and exclude the latest user message we just saved (we replace it with grounded prompt)
      const recentHistory: ChatMessageInput[] = historyRes.rows
        .reverse()
        .slice(0, -1)
        .map((r) => ({ role: r.role, content: r.content }));

      const groundedPrompt = buildGroundedUserPrompt(question, retrieval.chunks);

      let rawOutput = '';
      for await (const token of llmProvider.streamChat({
        systemPrompt: RAG_SYSTEM_PROMPT,
        messages: [...recentHistory, { role: 'user', content: groundedPrompt }],
      })) {
        rawOutput += token;
        params.onToken?.(token);
      }

      const verified = verifyAndResolveCitations(rawOutput, retrieval.chunks);
      finalContent = verified.cleanText;
      finalCitations = verified.citations;
      refused = verified.refused;
    } else {
      params.onToken?.(NOT_FOUND_RESPONSE);
    }
  } else {
    const noDocsMsg =
      'You do not have any processed documents yet. Upload a PDF, DOCX, TXT, or MD file and wait for its status to become Ready.';
    finalContent = noDocsMsg;
    params.onToken?.(noDocsMsg);
  }

  const savedAssistant = await db.query<{ id: string }>(
    `INSERT INTO messages (conversation_id, user_id, role, content, citations, refused)
     VALUES ($1, $2, 'assistant', $3, $4::jsonb, $5)
     RETURNING id`,
    [conversationId, userId, finalContent, JSON.stringify(finalCitations), refused]
  );

  return {
    messageId: savedAssistant.rows[0].id,
    content: finalContent,
    citations: finalCitations,
    refused,
  };
}

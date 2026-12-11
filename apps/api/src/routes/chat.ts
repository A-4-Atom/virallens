import { Router } from 'express';
import type pg from 'pg';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth.js';
import { HttpError } from '../middleware/error.js';
import type { EmbeddingProvider, LLMProvider } from '../providers/types.js';
import { runGroundedChatTurn } from '../rag/chatService.js';

const uuidSchema = z.string().uuid();
const askSchema = z.object({
  question: z.string().trim().min(1).max(4000),
});

export function createChatRouter(
  db: pg.Pool,
  llmProvider: LLMProvider,
  embeddingProvider: EmbeddingProvider
): Router {
  const router = Router();
  router.use(requireAuth);

  router.get('/conversations', async (req, res, next) => {
    try {
      const userId = req.user!.id;
      const rows = await db.query<{
        id: string;
        title: string;
        created_at: string;
        updated_at: string;
      }>(
        `SELECT id, title, created_at, updated_at
         FROM conversations
         WHERE user_id = $1
         ORDER BY updated_at DESC`,
        [userId]
      );
      res.json({
        conversations: rows.rows.map((r) => ({
          id: r.id,
          title: r.title,
          createdAt: r.created_at,
          updatedAt: r.updated_at,
        })),
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/conversations', async (req, res, next) => {
    try {
      const body = z
        .object({ title: z.string().trim().min(1).max(120).optional() })
        .parse(req.body ?? {});
      const userId = req.user!.id;
      const inserted = await db.query<{
        id: string;
        title: string;
        created_at: string;
        updated_at: string;
      }>(
        `INSERT INTO conversations (user_id, title)
         VALUES ($1, $2)
         RETURNING id, title, created_at, updated_at`,
        [userId, body.title ?? 'New Chat']
      );
      const conv = inserted.rows[0];
      res.status(201).json({
        conversation: {
          id: conv.id,
          title: conv.title,
          createdAt: conv.created_at,
          updatedAt: conv.updated_at,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/conversations/:id', async (req, res, next) => {
    try {
      const convId = uuidSchema.parse(req.params.id);
      const userId = req.user!.id;

      const convRes = await db.query<{
        id: string;
        title: string;
        created_at: string;
        updated_at: string;
      }>(
        `SELECT id, title, created_at, updated_at
         FROM conversations
         WHERE id = $1 AND user_id = $2`,
        [convId, userId]
      );
      if (!convRes.rowCount || convRes.rowCount === 0) {
        throw new HttpError(404, 'Conversation not found');
      }

      const msgsRes = await db.query<{
        id: string;
        role: 'user' | 'assistant';
        content: string;
        citations: unknown;
        refused: boolean;
        created_at: string;
      }>(
        `SELECT id, role, content, citations, refused, created_at
         FROM messages
         WHERE conversation_id = $1 AND user_id = $2
         ORDER BY created_at ASC`,
        [convId, userId]
      );

      const conv = convRes.rows[0];
      res.json({
        conversation: {
          id: conv.id,
          title: conv.title,
          createdAt: conv.created_at,
          updatedAt: conv.updated_at,
        },
        messages: msgsRes.rows.map((m) => ({
          id: m.id,
          role: m.role,
          content: m.content,
          citations: Array.isArray(m.citations) ? m.citations : [],
          refused: m.refused,
          createdAt: m.created_at,
        })),
      });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/conversations/:id', async (req, res, next) => {
    try {
      const convId = uuidSchema.parse(req.params.id);
      const userId = req.user!.id;
      const del = await db.query(
        `DELETE FROM conversations WHERE id = $1 AND user_id = $2`,
        [convId, userId]
      );
      if (!del.rowCount || del.rowCount === 0) {
        throw new HttpError(404, 'Conversation not found');
      }
      res.json({ deleted: true });
    } catch (err) {
      next(err);
    }
  });

  router.post('/conversations/:id/messages', async (req, res, next) => {
    try {
      const convId = uuidSchema.parse(req.params.id);
      const { question } = askSchema.parse(req.body);
      const userId = req.user!.id;

      // Verify ownership before starting SSE stream
      const convCheck = await db.query(
        `SELECT id FROM conversations WHERE id = $1 AND user_id = $2`,
        [convId, userId]
      );
      if (!convCheck.rowCount || convCheck.rowCount === 0) {
        throw new HttpError(404, 'Conversation not found');
      }

      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders();

      const sendEvent = (event: string, data: unknown) => {
        if (!res.writableEnded) {
          res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        }
      };

      const heartbeat = setInterval(() => {
        if (!res.writableEnded) {
          res.write(': ping\n\n');
        }
      }, 10_000);

      try {
        const result = await runGroundedChatTurn({
          db,
          llmProvider,
          embeddingProvider,
          userId,
          conversationId: convId,
          question,
          onStatus: (stage) => sendEvent('status', { stage }),
          onToken: (text) => sendEvent('token', { text }),
        });

        sendEvent('done', result);
      } catch (err) {
        console.error('[chat] Stream error:', err);
        const message =
          err instanceof Error ? err.message : 'Failed to generate answer';
        sendEvent('error', { error: message });
      } finally {
        clearInterval(heartbeat);
        if (!res.writableEnded) {
          res.end();
        }
      }
    } catch (err) {
      next(err);
    }
  });

  return router;
}

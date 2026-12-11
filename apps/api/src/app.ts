import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import type pg from 'pg';
import { config } from './config.js';
import { IngestionWorker } from './ingestion/worker.js';
import { errorHandler } from './middleware/error.js';
import type { EmbeddingProvider, LLMProvider } from './providers/types.js';
import { createAuthRouter } from './routes/auth.js';
import { createChatRouter } from './routes/chat.js';
import { createDocumentsRouter } from './routes/documents.js';

export interface AppDependencies {
  db: pg.Pool;
  llmProvider: LLMProvider;
  embeddingProvider: EmbeddingProvider;
  worker?: IngestionWorker;
  uploadDir?: string;
}

export function createApp(deps: AppDependencies): {
  app: Express;
  worker: IngestionWorker;
} {
  const app = express();
  app.set('trust proxy', 1);
  const worker =
    deps.worker ??
    new IngestionWorker(deps.db, deps.embeddingProvider, deps.uploadDir);

  app.use(helmet());
  app.use(
    cors({
      origin: config.CORS_ORIGIN.split(',').map((o) => o.trim()),
      credentials: true,
    })
  );
  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());

  app.get('/api/health', async (_req, res) => {
    try {
      await deps.db.query('SELECT 1');
      res.json({
        ok: true,
        llmProvider: deps.llmProvider.name,
        embeddingProvider: deps.embeddingProvider.name,
      });
    } catch {
      res.status(503).json({ ok: false, error: 'Database unavailable' });
    }
  });

  app.use('/api/auth', createAuthRouter(deps.db));
  app.use(
    '/api/documents',
    createDocumentsRouter(deps.db, worker, deps.uploadDir)
  );
  app.use(
    '/api/chat',
    createChatRouter(deps.db, deps.llmProvider, deps.embeddingProvider)
  );

  app.use(errorHandler);

  return { app, worker };
}

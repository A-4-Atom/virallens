import dns from 'node:dns';
import { config } from './config.js';
import { runMigrations } from './db/migrate.js';
import { pool } from './db/pool.js';
import {
  createEmbeddingProvider,
  createLLMProvider,
} from './providers/index.js';
import { createApp } from './app.js';

// Prefer IPv4 DNS order so Node fetch doesn't stall on IPv6 inside Docker
dns.setDefaultResultOrder('ipv4first');

async function main() {
  if (config.EMBEDDING_DIMENSIONS !== 768) {
    throw new Error(
      `EMBEDDING_DIMENSIONS must be 768 to match pgvector schema (got ${config.EMBEDDING_DIMENSIONS})`
    );
  }

  await runMigrations(pool);

  const llmProvider = createLLMProvider();
  const embeddingProvider = createEmbeddingProvider();
  const { app, worker } = createApp({
    db: pool,
    llmProvider,
    embeddingProvider,
  });

  await worker.recoverStuckJobs();

  const server = app.listen(config.PORT, () => {
    console.log(
      `[api] ViralLens API listening on port ${config.PORT} (llm=${llmProvider.name}, embeddings=${embeddingProvider.name})`
    );
  });

  const shutdown = async () => {
    console.log('[api] Shutting down...');
    server.close();
    await pool.end();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch(async (err) => {
  console.error('[api] Fatal startup error:', err);
  await pool.end().catch(() => {});
  process.exit(1);
});

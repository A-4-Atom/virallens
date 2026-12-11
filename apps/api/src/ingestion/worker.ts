import fs from 'node:fs/promises';
import path from 'node:path';
import type pg from 'pg';
import { withTransaction } from '../db/pool.js';
import type { EmbeddingProvider } from '../providers/types.js';
import { deleteStoredFile } from '../storage/localStorage.js';
import { chunkExtractedBlocks, type DocumentChunk } from './chunker.js';
import { extractFromDocxBuffer } from './docxExtractor.js';
import { extractFromPdfBuffer } from './pdfExtractor.js';
import { extractFromTextBuffer, type ExtractionResult } from './textExtractor.js';

export function toPgVectorLiteral(values: number[]): string {
  return `[${values.join(',')}]`;
}

export async function extractDocumentContent(
  filename: string,
  buffer: Buffer
): Promise<ExtractionResult> {
  const ext = path.extname(filename).toLowerCase();
  if (ext === '.pdf') {
    return extractFromPdfBuffer(buffer);
  }
  if (ext === '.docx') {
    return extractFromDocxBuffer(buffer);
  }
  return extractFromTextBuffer(buffer);
}

interface JobItem {
  versionId: string;
  userId: string;
}

export class IngestionWorker {
  private queue: JobItem[] = [];
  private activeCount = 0;
  private readonly maxConcurrency: number;

  constructor(
    private readonly db: pg.Pool,
    private readonly embeddingProvider: EmbeddingProvider,
    private readonly uploadDir?: string,
    maxConcurrency: number = 2
  ) {
    this.maxConcurrency = maxConcurrency;
  }

  enqueue(versionId: string, userId: string): void {
    this.queue.push({ versionId, userId });
    this.pump();
  }

  async recoverStuckJobs(): Promise<void> {
    const stuck = await this.db.query<{
      id: string;
      user_id: string;
      file_path: string;
    }>(
      `SELECT id, user_id, file_path
       FROM document_versions
       WHERE status = 'processing'
       ORDER BY created_at ASC`
    );

    for (const row of stuck.rows) {
      try {
        await fs.access(row.file_path);
        this.enqueue(row.id, row.user_id);
      } catch {
        await this.db.query(
          `UPDATE document_versions
           SET status = 'failed',
               error = 'Ingestion interrupted and source file was not found'
           WHERE id = $1 AND user_id = $2`,
          [row.id, row.user_id]
        );
      }
    }
  }

  private pump(): void {
    while (this.activeCount < this.maxConcurrency && this.queue.length > 0) {
      const job = this.queue.shift()!;
      this.activeCount++;
      this.processJob(job.versionId, job.userId)
        .catch((err) => {
          console.error('[worker] Unhandled job error:', err);
        })
        .finally(() => {
          this.activeCount--;
          this.pump();
        });
    }
  }

  async processJob(versionId: string, userId: string): Promise<void> {
    const versionRes = await this.db.query<{
      id: string;
      document_id: string;
      user_id: string;
      original_filename: string;
      file_path: string;
      status: string;
    }>(
      `SELECT id, document_id, user_id, original_filename, file_path, status
       FROM document_versions
       WHERE id = $1 AND user_id = $2`,
      [versionId, userId]
    );

    if (!versionRes.rowCount || versionRes.rowCount === 0) {
      return;
    }

    const version = versionRes.rows[0];

    try {
      const buffer = await fs.readFile(version.file_path);
      const extraction = await extractDocumentContent(
        version.original_filename,
        buffer
      );
      const chunks = chunkExtractedBlocks(extraction.blocks);

      if (chunks.length === 0) {
        throw new Error('No readable chunks could be produced from document');
      }

      const embeddings = await this.embeddingProvider.embedDocuments(
        chunks.map((c) => c.content)
      );

      if (embeddings.length !== chunks.length) {
        throw new Error('Embedding count mismatch during ingestion');
      }

      const oldFilePaths = await withTransaction(async (client) => {
        // Confirm document & version still exist (not deleted while processing)
        const stillExists = await client.query<{ id: string }>(
          `SELECT dv.id
           FROM document_versions dv
           JOIN documents d ON d.id = dv.document_id
           WHERE dv.id = $1 AND dv.user_id = $2 AND d.user_id = $2`,
          [version.id, userId]
        );
        if (!stillExists.rowCount || stillExists.rowCount === 0) {
          return [] as string[];
        }

        // Ensure idempotency if a version is reprocessed after a crash
        await client.query(
          `DELETE FROM chunks
           WHERE version_id = $1 AND user_id = $2`,
          [version.id, userId]
        );

        await this.insertChunkBatch(
          client,
          userId,
          version.document_id,
          version.id,
          chunks,
          embeddings
        );

        const prevRes = await client.query<{ id: string; file_path: string }>(
          `SELECT id, file_path
           FROM document_versions
           WHERE document_id = $1 AND user_id = $2 AND id <> $3`,
          [version.document_id, userId, version.id]
        );

        // Retire old versions and purge old chunks so old versions can never be retrieved
        await client.query(
          `UPDATE document_versions
           SET is_current = FALSE
           WHERE document_id = $1 AND user_id = $2 AND id <> $3 AND is_current = TRUE`,
          [version.document_id, userId, version.id]
        );

        await client.query(
          `DELETE FROM chunks
           WHERE document_id = $1 AND user_id = $2 AND version_id <> $3`,
          [version.document_id, userId, version.id]
        );

        await client.query(
          `UPDATE document_versions
           SET status = 'ready',
               is_current = TRUE,
               page_count = $3,
               chunk_count = $4,
               error = NULL
           WHERE id = $1 AND user_id = $2`,
          [version.id, userId, extraction.pageCount, chunks.length]
        );

        await client.query(
          `UPDATE documents
           SET updated_at = NOW()
           WHERE id = $1 AND user_id = $2`,
          [version.document_id, userId]
        );

        return prevRes.rows.map((r) => r.file_path);
      }, this.db);

      for (const oldPath of oldFilePaths) {
        await deleteStoredFile(oldPath, this.uploadDir).catch((e) =>
          console.warn('[worker] Failed to delete superseded file:', e)
        );
      }
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Document processing failed';
      await this.db.query(
        `UPDATE document_versions
         SET status = 'failed',
             is_current = FALSE,
             error = $3
         WHERE id = $1 AND user_id = $2`,
        [version.id, userId, message]
      );
    }
  }

  private async insertChunkBatch(
    client: pg.PoolClient,
    userId: string,
    documentId: string,
    versionId: string,
    chunks: DocumentChunk[],
    embeddings: number[][]
  ): Promise<void> {
    const batchSize = 50;
    for (let i = 0; i < chunks.length; i += batchSize) {
      const slice = chunks.slice(i, i + batchSize);
      const values: unknown[] = [];
      const placeholders: string[] = [];
      let param = 1;
      for (let j = 0; j < slice.length; j++) {
        const chunk = slice[j];
        const vec = toPgVectorLiteral(embeddings[i + j]);
        placeholders.push(
          `($${param++}, $${param++}, $${param++}, $${param++}, $${param++}, $${param++}, $${param++}, $${param++}, $${param++}::vector)`
        );
        values.push(
          userId,
          documentId,
          versionId,
          chunk.pageStart,
          chunk.pageEnd,
          chunk.chunkIndex,
          chunk.chunkType,
          chunk.content,
          vec
        );
      }

      await client.query(
        `INSERT INTO chunks (
           user_id, document_id, version_id,
           page_start, page_end, chunk_index,
           chunk_type, content, embedding
         ) VALUES ${placeholders.join(', ')}`,
        values
      );
    }
  }
}

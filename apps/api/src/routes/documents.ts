import path from 'node:path';
import { Router } from 'express';
import multer from 'multer';
import type pg from 'pg';
import { z } from 'zod';
import { config } from '../config.js';
import { withTransaction } from '../db/pool.js';
import { validateUploadedFile } from '../ingestion/fileCheck.js';
import type { IngestionWorker } from '../ingestion/worker.js';
import { requireAuth } from '../middleware/auth.js';
import { HttpError } from '../middleware/error.js';
import { deleteStoredFile, saveUserFile } from '../storage/localStorage.js';

const uuidParamSchema = z.string().uuid();

interface DocumentRow {
  id: string;
  name: string;
  created_at: string;
  updated_at: string;
}

interface VersionRow {
  id: string;
  document_id: string;
  version_number: number;
  original_filename: string;
  mime_type: string;
  file_size: number;
  status: 'processing' | 'ready' | 'failed';
  is_current: boolean;
  page_count: number | null;
  chunk_count: number;
  error: string | null;
  created_at: string;
}

export function createDocumentsRouter(
  db: pg.Pool,
  worker: IngestionWorker,
  uploadDir: string = config.UPLOAD_DIR
): Router {
  const router = Router();
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: config.MAX_FILE_SIZE_MB * 1024 * 1024,
      files: 1,
    },
  });

  router.use(requireAuth);

  router.get('/', async (req, res, next) => {
    try {
      const userId = req.user!.id;
      const docsRes = await db.query<DocumentRow>(
        `SELECT id, name, created_at, updated_at
         FROM documents
         WHERE user_id = $1
         ORDER BY updated_at DESC`,
        [userId]
      );

      const versionsRes = await db.query<VersionRow>(
        `SELECT id, document_id, version_number, original_filename, mime_type,
                file_size, status, is_current, page_count, chunk_count, error, created_at
         FROM document_versions
         WHERE user_id = $1
         ORDER BY version_number DESC`,
        [userId]
      );

      const versionsByDoc = new Map<string, VersionRow[]>();
      for (const v of versionsRes.rows) {
        const list = versionsByDoc.get(v.document_id) ?? [];
        list.push(v);
        versionsByDoc.set(v.document_id, list);
      }

      const documents = docsRes.rows.map((doc) => {
        const versions = versionsByDoc.get(doc.id) ?? [];
        const currentVersion = versions.find((v) => v.is_current) ?? null;
        const latestVersion = versions[0] ?? null;
        return {
          id: doc.id,
          name: doc.name,
          createdAt: doc.created_at,
          updatedAt: doc.updated_at,
          currentVersion: currentVersion
            ? formatVersion(currentVersion)
            : null,
          latestVersion: latestVersion ? formatVersion(latestVersion) : null,
          versions: versions.map(formatVersion),
        };
      });

      res.json({ documents });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id', async (req, res, next) => {
    try {
      const docId = uuidParamSchema.parse(req.params.id);
      const userId = req.user!.id;

      const docRes = await db.query<DocumentRow>(
        `SELECT id, name, created_at, updated_at
         FROM documents
         WHERE id = $1 AND user_id = $2`,
        [docId, userId]
      );
      if (!docRes.rowCount || docRes.rowCount === 0) {
        throw new HttpError(404, 'Document not found');
      }

      const versionsRes = await db.query<VersionRow>(
        `SELECT id, document_id, version_number, original_filename, mime_type,
                file_size, status, is_current, page_count, chunk_count, error, created_at
         FROM document_versions
         WHERE document_id = $1 AND user_id = $2
         ORDER BY version_number DESC`,
        [docId, userId]
      );

      const doc = docRes.rows[0];
      const versions = versionsRes.rows;
      const currentVersion = versions.find((v) => v.is_current) ?? null;
      const latestVersion = versions[0] ?? null;

      res.json({
        document: {
          id: doc.id,
          name: doc.name,
          createdAt: doc.created_at,
          updatedAt: doc.updated_at,
          currentVersion: currentVersion ? formatVersion(currentVersion) : null,
          latestVersion: latestVersion ? formatVersion(latestVersion) : null,
          versions: versions.map(formatVersion),
        },
      });
    } catch (err) {
      next(err);
    }
  });

  async function handleUpload(
    userId: string,
    file: Express.Multer.File | undefined,
    targetDocumentId?: string
  ) {
    if (!file) {
      throw new HttpError(400, 'No file uploaded (expected field "file")');
    }

    const validated = validateUploadedFile(file.originalname, file.buffer);
    const safeDisplayName = path.basename(file.originalname).slice(0, 200);
    const storedPath = await saveUserFile(
      userId,
      validated.extension,
      file.buffer,
      uploadDir
    );

    try {
      const result = await withTransaction(async (client) => {
        let documentId = targetDocumentId;
        let versionNumber = 1;

        if (documentId) {
          const existingDoc = await client.query<{ id: string }>(
            `SELECT id FROM documents WHERE id = $1 AND user_id = $2 FOR UPDATE`,
            [documentId, userId]
          );
          if (!existingDoc.rowCount || existingDoc.rowCount === 0) {
            throw new HttpError(404, 'Document not found');
          }

          const maxVer = await client.query<{ max_ver: number }>(
            `SELECT COALESCE(MAX(version_number), 0)::int AS max_ver
             FROM document_versions
             WHERE document_id = $1 AND user_id = $2`,
            [documentId, userId]
          );
          versionNumber = (maxVer.rows[0]?.max_ver ?? 0) + 1;
        } else {
          const insertedDoc = await client.query<{ id: string }>(
            `INSERT INTO documents (user_id, name)
             VALUES ($1, $2)
             RETURNING id`,
            [userId, safeDisplayName]
          );
          documentId = insertedDoc.rows[0].id;
        }

        const insertedVer = await client.query<VersionRow>(
          `INSERT INTO document_versions (
             document_id, user_id, version_number, original_filename,
             mime_type, file_size, file_path, status, is_current
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'processing', FALSE)
           RETURNING id, document_id, version_number, original_filename, mime_type,
                     file_size, status, is_current, page_count, chunk_count, error, created_at`,
          [
            documentId,
            userId,
            versionNumber,
            safeDisplayName,
            validated.mimeType,
            file.size,
            storedPath,
          ]
        );

        return {
          documentId,
          version: insertedVer.rows[0],
        };
      }, db);

      worker.enqueue(result.version.id, userId);

      return {
        documentId: result.documentId,
        version: formatVersion(result.version),
      };
    } catch (err) {
      await deleteStoredFile(storedPath, uploadDir).catch(() => {});
      throw err;
    }
  }

  router.post('/', upload.single('file'), async (req, res, next) => {
    try {
      const bodySchema = z.object({
        documentId: z.string().uuid().optional(),
      });
      const parsed = bodySchema.parse(req.body ?? {});
      const payload = await handleUpload(
        req.user!.id,
        req.file,
        parsed.documentId
      );
      res.status(202).json(payload);
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/versions', upload.single('file'), async (req, res, next) => {
    try {
      const docId = uuidParamSchema.parse(req.params.id);
      const payload = await handleUpload(req.user!.id, req.file, docId);
      res.status(202).json(payload);
    } catch (err) {
      next(err);
    }
  });

  router.delete('/:id', async (req, res, next) => {
    try {
      const docId = uuidParamSchema.parse(req.params.id);
      const userId = req.user!.id;

      const deletedFiles = await withTransaction(async (client) => {
        const docCheck = await client.query<{ id: string }>(
          `SELECT id FROM documents WHERE id = $1 AND user_id = $2`,
          [docId, userId]
        );
        if (!docCheck.rowCount || docCheck.rowCount === 0) {
          throw new HttpError(404, 'Document not found');
        }

        const filesRes = await client.query<{ file_path: string }>(
          `SELECT file_path
           FROM document_versions
           WHERE document_id = $1 AND user_id = $2`,
          [docId, userId]
        );

        // Cascade deletes document_versions and chunks
        await client.query(
          `DELETE FROM documents WHERE id = $1 AND user_id = $2`,
          [docId, userId]
        );

        // Scrub cited passages for this deleted document from message history
        await client.query(
          `UPDATE messages
           SET citations = (
             SELECT COALESCE(
               jsonb_agg(
                 CASE
                   WHEN elem->>'documentId' = $1
                   THEN jsonb_build_object(
                     'sourceId', elem->>'sourceId',
                     'documentId', elem->>'documentId',
                     'documentName', '[Deleted document]',
                     'versionNumber', COALESCE((elem->>'versionNumber')::int, 1),
                     'pageStart', COALESCE((elem->>'pageStart')::int, 1),
                     'pageEnd', COALESCE((elem->>'pageEnd')::int, 1),
                     'snippet', '[Source deleted]',
                     'deleted', true
                   )
                   ELSE elem
                 END
               ),
               '[]'::jsonb
             )
             FROM jsonb_array_elements(citations) AS elem
           )
           WHERE user_id = $2
             AND citations @> $3::jsonb`,
          [docId, userId, JSON.stringify([{ documentId: docId }])]
        );

        return filesRes.rows.map((r) => r.file_path);
      }, db);

      for (const filePath of deletedFiles) {
        await deleteStoredFile(filePath, uploadDir).catch((e) =>
          console.warn('[delete] Failed to unlink file:', e)
        );
      }

      res.json({ deleted: true, id: docId });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

function formatVersion(v: VersionRow) {
  return {
    id: v.id,
    documentId: v.document_id,
    versionNumber: v.version_number,
    originalFilename: v.original_filename,
    mimeType: v.mime_type,
    fileSize: v.file_size,
    status: v.status,
    isCurrent: v.is_current,
    pageCount: v.page_count,
    chunkCount: v.chunk_count,
    error: v.error,
    createdAt: v.created_at,
  };
}

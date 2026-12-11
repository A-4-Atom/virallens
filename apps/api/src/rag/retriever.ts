import type pg from 'pg';
import { config } from '../config.js';
import { toPgVectorLiteral } from '../ingestion/worker.js';
import type { EmbeddingProvider } from '../providers/types.js';

export interface RetrievedChunk {
  sourceId: string;
  chunkId: string;
  documentId: string;
  documentName: string;
  versionId: string;
  versionNumber: number;
  pageStart: number;
  pageEnd: number;
  chunkType: 'text' | 'table';
  content: string;
  cosineSim: number;
  ftsRank: number;
  rrfScore: number;
}

export interface RetrievalOutcome {
  chunks: RetrievedChunk[];
  confident: boolean;
  maxCosineSim: number;
  hasKeywordMatch: boolean;
}

interface RawRow {
  chunk_id: string;
  document_id: string;
  document_name: string;
  version_id: string;
  version_number: number;
  page_start: number;
  page_end: number;
  chunk_type: 'text' | 'table';
  content: string;
  cosine_sim: number;
  fts_rank: number;
}

const RRF_K = 60;

/**
 * Build an OR-based Postgres tsquery from natural-language user questions so
 * conversational words ("tell", "pdf", "please") don't zero out keyword matches.
 */
export function buildLooseTsQuerySql(): string {
  return `NULLIF(replace(plainto_tsquery('english', $3)::text, ' & ', ' | '), '')::tsquery`;
}

export function fuseRankings(
  vectorRows: RawRow[],
  ftsRows: RawRow[],
  topK: number
): RetrievedChunk[] {
  const byId = new Map<
    string,
    {
      row: RawRow;
      vectorRank: number | null;
      ftsRankPos: number | null;
    }
  >();

  vectorRows.forEach((row, idx) => {
    byId.set(row.chunk_id, {
      row,
      vectorRank: idx + 1,
      ftsRankPos: null,
    });
  });

  ftsRows.forEach((row, idx) => {
    const existing = byId.get(row.chunk_id);
    if (existing) {
      existing.ftsRankPos = idx + 1;
      existing.row.fts_rank = Math.max(existing.row.fts_rank, row.fts_rank);
    } else {
      byId.set(row.chunk_id, {
        row,
        vectorRank: null,
        ftsRankPos: idx + 1,
      });
    }
  });

  const fused = Array.from(byId.values()).map((entry) => {
    const vScore = entry.vectorRank ? 1 / (RRF_K + entry.vectorRank) : 0;
    const fScore = entry.ftsRankPos ? 1 / (RRF_K + entry.ftsRankPos) : 0;
    return {
      chunkId: entry.row.chunk_id,
      documentId: entry.row.document_id,
      documentName: entry.row.document_name,
      versionId: entry.row.version_id,
      versionNumber: entry.row.version_number,
      pageStart: entry.row.page_start,
      pageEnd: entry.row.page_end,
      chunkType: entry.row.chunk_type,
      content: entry.row.content,
      cosineSim: Number(entry.row.cosine_sim),
      ftsRank: Number(entry.row.fts_rank),
      rrfScore: vScore + fScore,
    };
  });

  fused.sort((a, b) => b.rrfScore - a.rrfScore);

  return fused.slice(0, topK).map((chunk, idx) => ({
    ...chunk,
    sourceId: `S${idx + 1}`,
  }));
}

export async function retrieveForUser(
  db: pg.Pool,
  embeddingProvider: EmbeddingProvider,
  userId: string,
  query: string,
  options: { topK?: number; minSimilarity?: number } = {}
): Promise<RetrievalOutcome> {
  const topK = options.topK ?? config.RAG_TOP_K;
  const minSimilarity = options.minSimilarity ?? config.RAG_MIN_SIMILARITY;
  const candidateLimit = Math.max(topK * 3, 15);

  const queryVec = await embeddingProvider.embedQuery(query);
  const vecLiteral = toPgVectorLiteral(queryVec);

  const vectorRes = await db.query<RawRow>(
    `SELECT c.id AS chunk_id,
            c.document_id,
            d.name AS document_name,
            c.version_id,
            dv.version_number,
            c.page_start,
            c.page_end,
            c.chunk_type,
            c.content,
            (1 - (c.embedding <=> $2::vector))::float8 AS cosine_sim,
            0::float8 AS fts_rank
     FROM chunks c
     JOIN document_versions dv ON dv.id = c.version_id
     JOIN documents d ON d.id = c.document_id
     WHERE c.user_id = $1
       AND dv.user_id = $1
       AND d.user_id = $1
       AND dv.is_current = TRUE
       AND dv.status = 'ready'
     ORDER BY c.embedding <=> $2::vector ASC
     LIMIT $3`,
    [userId, vecLiteral, candidateLimit]
  );

  // Full-text lexical search (OR-matched after stopword/stem normalization)
  // helps match exact clause numbers, IDs, headings, and table cells.
  const looseQueryExpr = buildLooseTsQuerySql();
  const ftsRes = await db.query<RawRow>(
    `SELECT c.id AS chunk_id,
            c.document_id,
            d.name AS document_name,
            c.version_id,
            dv.version_number,
            c.page_start,
            c.page_end,
            c.chunk_type,
            c.content,
            (1 - (c.embedding <=> $2::vector))::float8 AS cosine_sim,
            ts_rank_cd(c.content_tsv, ${looseQueryExpr})::float8 AS fts_rank
     FROM chunks c
     JOIN document_versions dv ON dv.id = c.version_id
     JOIN documents d ON d.id = c.document_id
     WHERE c.user_id = $1
       AND dv.user_id = $1
       AND d.user_id = $1
       AND dv.is_current = TRUE
       AND dv.status = 'ready'
       AND ${looseQueryExpr} IS NOT NULL
       AND c.content_tsv @@ ${looseQueryExpr}
     ORDER BY fts_rank DESC
     LIMIT $4`,
    [userId, vecLiteral, query, candidateLimit]
  );

  const merged = fuseRankings(vectorRes.rows, ftsRes.rows, topK);

  if (merged.length === 0) {
    return {
      chunks: [],
      confident: false,
      maxCosineSim: 0,
      hasKeywordMatch: false,
    };
  }

  const maxCosineSim = Math.max(...merged.map((c) => c.cosineSim));
  const hasKeywordMatch = merged.some((c) => c.ftsRank > 0.01);

  // Refusal gate relies on raw cosine similarity (not rank-only RRF score)
  // plus keyword presence so out-of-domain questions refuse reliably.
  const confident =
    maxCosineSim >= minSimilarity ||
    (hasKeywordMatch && maxCosineSim >= minSimilarity * 0.75);

  return {
    chunks: merged,
    confident,
    maxCosineSim,
    hasKeywordMatch,
  };
}

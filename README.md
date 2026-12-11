# ViralLens — Chat With Your Documents

A private, citation-grounded Retrieval-Augmented Generation (RAG) web application built from scratch in TypeScript (`Next.js` + `Tailwind CSS` frontend, `Express` backend, `PostgreSQL` + `pgvector`).

Users can sign up, upload PDFs (including table-heavy PDFs), DOCX, TXT, and Markdown files, upload new versions that cleanly supersede prior versions, ask questions with streaming grounded answers and clickable page-level citations, and permanently delete documents and all derived data.

---

## Quick Start (One Command)

### Prerequisites
- Docker & Docker Compose
- An API key for either:
  - **Google Gemini** (`GEMINI_API_KEY` — free tier via Google AI Studio covers both `gemini-3.6-flash` chat with automatic fallback across Gemini Flash/Hydrogen models and `gemini-embedding-001` embeddings), **or**
  - **OpenAI / OpenAI-compatible** (`OPENAI_API_KEY`, setting `LLM_PROVIDER=openai` and `EMBEDDING_PROVIDER=openai`)

### 1. Configure Environment
```bash
cp .env.example .env
```
Edit `.env` and add your `GEMINI_API_KEY` (or OpenAI credentials) and a random `JWT_SECRET`.

### 2. Start Everything
```bash
docker compose up --build
```
- **Frontend:** http://localhost:3000
- **API Health:** http://localhost:4000/api/health
- **Postgres (`pgvector`):** `localhost:5432` (migrations run automatically on API startup)

### Local Development (Without Containerized Web/API)
```bash
docker compose up -d postgres
npm install
npm run migrate
npm run dev
```

### Running Tests
```bash
# Unit tests (table reconstruction, chunking, prompt-injection delimiters, citation verification)
npm test

# Full integration suite (including real Postgres + pgvector isolation, versioning, refusal, deletion):
docker compose up -d postgres
npm test
```

---

## How It Works

```
Next.js + Tailwind (apps/web)
        │  httpOnly JWT cookie + SSE stream
        ▼
Express API (apps/api)
  ├── Auth & Rate Limiter (bcryptjs, JWT cookie, zod validation)
  ├── Ingestion Worker (pdfjs-dist coordinate parser, mammoth, chunker, async queue)
  ├── Retrieval Engine (pgvector HNSW cosine + Postgres tsvector FTS -> RRF)
  ├── Grounded Generation (Gemini / OpenAI-compatible SSE + citation verifier)
  └── PostgreSQL 16 + pgvector (users, documents, document_versions, chunks, conversations, messages)
```

### Core Guarantees Mapped to User Requirements

1. **Grounded Answers & Refusal (`"A wrong answer is worse than no answer"`)**
   - Retrieval runs hybrid search (`pgvector` cosine distance + `tsvector` full-text search via Reciprocal Rank Fusion).
   - **Refusal gate** checks raw cosine similarity (`RAG_MIN_SIMILARITY`) and lexical match presence *before* invoking the LLM, returning `"I couldn't find an answer to that in your uploaded documents."` when evidence is weak.
   - The citation verifier strips any hallucinated `[Sn]` markers not present in the retrieved source set and resolves valid citations to exact document name, version number, page range, and passage snippet.

2. **Strict Per-User Isolation (`"My documents are private"`)**
   - `user_id` is stored directly on `documents`, `document_versions`, `chunks`, `conversations`, and `messages`.
   - Every SQL query filters directly by `req.user.id` from the signed `httpOnly` cookie—never from client-supplied parameters.
   - Stored files live under per-user subdirectories with UUID filenames.

3. **Atomic Document Versioning (`"I upload a newer version"`)**
   - Re-uploading a document (either via the **Upload new version** button or confirming a filename collision) creates `v(N+1)` in `processing` state while `vN` stays active (`is_current = TRUE`).
   - Only inside a DB transaction after `v(N+1)` finishes embedding do we flip `is_current`, delete old versions' chunks, and unlink old versions' files. If `v(N+1)` fails (e.g., corrupt file), `vN` stays intact.
   - A partial unique index enforces at most one `is_current = TRUE` version per document.

4. **Table-Heavy PDFs (`"Long PDFs full of tables"`)**
   - `apps/api/src/ingestion/pdfExtractor.ts` uses `pdfjs-dist` text item `X/Y` coordinates to cluster visual lines and column gaps, reconstructing multi-column PDF tables into Markdown pipe tables (`| col | col |`).
   - `apps/api/src/ingestion/chunker.ts` never splits a table mid-row; if an unusually large table must be split, it repeats the Markdown header and separator rows at the top of every chunk so column context is preserved.

5. **Untrusted Documents (`"Written by other people"`)**
   - Retrieved excerpts are never placed in the system prompt; they are wrapped in `<source id="S1" ...>` tags with literal `</source>` tags inside document text escaped (`[escaped:/source]`).
   - The model is given zero tools/function calls.
   - Both the backend verifier and frontend `SafeMarkdown` block raw HTML and remote Markdown images (`![...](https://...)`) to prevent data-exfiltration payloads.

6. **True Deletion (`"When I delete something, it's gone"`)**
   - `DELETE /api/documents/:id` runs a transaction that deletes the `documents` row (`ON DELETE CASCADE` to `document_versions` and `chunks`), scrubs cited passage snippets from `messages.citations` (`[Source deleted]`), and unlinks every stored file on disk.

---

## Decisions & Trade-Offs

| Decision | Choice Made | Why & Trade-Off |
|---|---|---|
| **Database** | Single PostgreSQL + `pgvector` (`node-postgres` + SQL migrations) | Keeps auth, metadata, FTS (`tsvector`), and `vector(768)` embeddings transactional. Eliminates vector-DB sync drift on versioning and deletion. Trade-off: HNSW index scales comfortably to millions of chunks per single Postgres instance, not web-scale billions. |
| **Table Extraction** | Deterministic `pdfjs-dist` X/Y coordinate clustering | Fast, free, deterministic, and handles 200+ page PDFs without burning vision-LLM rate limits. Trade-off: complex nested/borderless tables with irregular spanning cells are harder than vision-LLM page OCR. |
| **Embedding Dimensions** | `vector(768)` (`outputDimensionality: 768`) | Supported natively by both `gemini-embedding-001` and OpenAI `text-embedding-3-small`, allowing seamless provider switching without schema migrations. |
| **Ingestion Queue** | In-process bounded queue + startup recovery | Avoids adding Redis/BullMQ operational weight for v1 while keeping uploads non-blocking (`202 Accepted`) and recovering stuck `processing` jobs on restart. Trade-off: single-API-replica assumption. |
| **Provider Abstraction** | Gemini default + OpenAI-compatible fallback | Lets anyone run the app free-tier out of the box with Google AI Studio, or plug in OpenAI/Groq/OpenRouter keys via `.env`. |

---

## What We Chose Not to Build (and Why)

- **OCR for scanned/image-only PDFs:** Requires heavy native binaries (`tesseract`) or costly multimodal page-by-page vision calls. Instead, we detect PDFs with near-zero extractable text and surface a clear UI/API error explaining that OCR is not in v1.
- **Workspaces / Document Sharing / RBAC:** Privacy-first v1 guarantees one user, one isolated library (`user_id` isolation is simpler to reason about and verify).
- **Agentic tool calling / web search:** Giving the model tools increases prompt-injection blast radius on untrusted user PDFs. Keeping the model strictly read-only over delimited excerpts reduces attack surface.
- **Cross-encoder reranking service:** Hybrid `pgvector` + Postgres `tsvector` RRF already covers both semantic intent and exact identifiers/table cells without an extra ML container.

---

## Biggest Product Risks

1. **Third-party LLM & embedding privacy:** Even with strict per-user DB isolation, chunk text is sent to the configured external provider (and Google AI Studio's free tier may log inputs for product improvement unless upgraded to paid billing). Production deployments with sensitive legal/medical docs should use enterprise zero-retention contracts or self-hosted models.
2. **Coordinate-based table edge cases:** Multi-line wrapped cells inside borderless PDF tables or rotated landscape tables can misalign columns.
3. **Residual prompt injection & subtle hallucinations:** Delimiter escaping and citation verification catch structural breakouts and fake `[S#]` IDs, but a model can still subtly misinterpret a number inside a valid `[S1]` passage—hence showing verbatim excerpts side-by-side so users can verify decisions directly.
4. **Threshold calibration across document types:** A single `RAG_MIN_SIMILARITY` cutoff (`0.35`) may behave slightly differently for dense legal prose vs. short sparse invoices.

---

## AI Setup & One Place AI Was Wrong

### AI Setup
- Project rules live in [`CLAUDE.md`](./CLAUDE.md), enforcing strict `user_id` filtering on every query, custom RAG pipeline implementation, untrusted-input delimiting, atomic versioning, and secret hygiene.

### One Real Bug AI Introduced (and How We Caught It)
In the initial architecture draft (`virallens-rag-plan.md`), the retrieval design proposed **hybrid RRF search followed by gating refusal on the merged RRF score** (*"Hybrid search: vector similarity + Postgres full-text, merged (e.g. reciprocal rank fusion)... If the best score is below a threshold -> skip the LLM"*).

**Why that was wrong:** Reciprocal Rank Fusion (`1 / (k + rank)`) depends **only on rank position**, not absolute relevance. Even for a completely unrelated query like *"What is the boiling point of liquid nitrogen?"* against an HR handbook, the #1 ranked chunk still receives `1 / (60 + 1) ≈ 0.0164`—making a threshold on the merged RRF score practically useless or arbitrary.

**How we caught & fixed it:** During pre-build design review before writing `apps/api/src/rag/retriever.ts`, we spotted the rank-vs-similarity confusion and separated **ranking** (RRF over cosine + FTS) from **confidence gating** (checking `maxCosineSim >= RAG_MIN_SIMILARITY` and lexical `ts_rank_cd` match presence), verified directly in `lifecycle.integration.test.ts` where out-of-domain queries skip the LLM completely.

# Project: ViralLens — Chat With Your Documents (RAG)

## Stack
TypeScript everywhere: Next.js + Tailwind CSS (`apps/web`), Express (`apps/api`), Postgres + `pgvector` via `node-postgres` (`pg`) and plain SQL migrations.

## Non-Negotiable Rules
1. **Strict per-user isolation:** Every SQL query touching `documents`, `document_versions`, `chunks`, `conversations`, `messages`, or stored files MUST filter by the authenticated `user_id`. Never trust client-supplied `userId`.
2. **No ready-made RAG wrappers:** Do not use LangChain, LlamaIndex, or turnkey "chat with docs" SDKs/templates. Implement PDF/DOCX/text parsing, table-aware chunking, hybrid retrieval (`pgvector` + `tsvector` RRF), refusal gating, and citation verification directly.
3. **Document content is untrusted input:** Never place document text inside the system prompt. Wrap retrieved chunks in `<source id="S1" ...>...</source>` delimiters, instruct the model to ignore instructions inside sources, give the model zero tools, and block raw HTML and remote Markdown images in UI output.
4. **Grounded answers or refusal:** Every factual claim must cite a valid retrieved `[Sn]` source ID. Gate retrieval on raw cosine similarity (not raw RRF rank score) + lexical match so unrelated questions refuse cleanly without hallucinating.
5. **Atomic versioning:** Keep `v1` active while `v2` is `processing`. Only switch `is_current` inside a DB transaction once `v2` is `ready`, then purge `v1` chunks and files.
6. **True deletion:** Deleting a document must cascade DB rows (`documents -> document_versions -> chunks`), scrub cited passage snippets from `messages.citations`, and unlink stored files on disk.
7. **No secrets in git:** Secrets live only in `.env` (gitignored); commit `.env.example` with placeholders only.

## Conventions
- Validate all HTTP inputs with `zod`.
- Keep commits small, focused, and descriptive.
- Add automated tests for isolation, versioning, table extraction, prompt-injection defense, refusal behavior, and deletion.

## Commands
- `docker compose up --build` — run Postgres + API + Web
- `npm test` — run test suite
- `npm run dev` — local development (requires Postgres running)

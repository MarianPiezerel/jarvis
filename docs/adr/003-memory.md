# ADR-003: Memory storage and retrieval

Date: 2026-12-13 · Status: Accepted

## Decision
One `memories` table with `scope` (global/project/agent), `kind`, `importance`,
`expires_at`, `superseded_by`, content hash and a `vector(384)` embedding (HNSW).
Retrieval is hybrid (vector + full-text) with re-ranking by similarity,
importance and recency, packed into a per-call token budget. Embeddings come from
a pluggable provider; default is a local model (bge-small via transformers.js),
so the system works without an extra API key. Voyage AI is the upgrade path.
Duplicates are detected by hash and by cosine ≥ 0.92 within scope. A nightly job
consolidates, summarises old episodes, and deletes expired items.

## Alternatives
Sending all memory every call (rejected by the owner: cost and noise); Claude's
memory tool alone (file-like, no semantic search across scopes); a separate
vector DB (unnecessary).

## Consequences
Changing the embedding model requires re-embedding, which the consolidation job
supports. Vector dimension is fixed per deployment and stored in settings.

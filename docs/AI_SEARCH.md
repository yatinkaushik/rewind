# Local AI & Hybrid Search Architecture

## 1. Chunking
- Targets **~256 estimated model tokens** per chunk with **~32-token** overlap (`src/capture/chunker.ts`).
- Preserves paragraph and sentence boundaries, prepends document title to the first chunk, and deduplicates identical normalized chunks.

## 2. Keyword Retrieval (BM25)
- `src/search/tokenizer.ts` preserves identifiers, numbers (prices, stipends, ports), and hyphenated/dotted technical terms (`k8s-networking`, `node.js`).
- `src/search/bm25.ts` queries `keywordIndex` per term via `IDBKeyRange.only()` and computes BM25 (`k1 = 1.2`, `b = 0.75`, title boost `2.2x`, query-term coverage bonus).
- Works instantaneously upon capture or history import, even before semantic embeddings finish.

## 3. Semantic Retrieval (384-d Embeddings)
- Uses `@huggingface/transformers` with `Xenova/all-MiniLM-L6-v2` (`dtype: 'q8'`, 384-d mean-pooled, L2-normalized vectors) running in the MV3 offscreen document.
- `VectorIndexCache` caches normalized `Float32Array` embeddings in memory and invalidates on document insert/update/delete.

## 4. Natural Language Query Parsing & RRF Fusion
- `src/search/query-parser.ts` parses temporal phrases (`today`, `yesterday`, `this week`, `last week`, `last month`, `past N days`, `YYYY-MM-DD`) and explicit `site:` / `category:` filters without silently discarding uncertain query terms.
- `src/search/rrf.ts` merges BM25 and vector rankings with **Reciprocal Rank Fusion (`k = 60`)**, MaxP document-level deduplication, gentle recency/visit signals, and matched-term snippet extraction.

## 5. Conversational AI (Ask AI)
- **Local Extractive Mode (Default):** Zero-LLM, zero-API-key synthesis (`src/ai/extractive-qa.ts`) extracting top grounded sentences with clickable `[N]` citations and explicit insufficient-evidence reporting.
- **Optional Cloud Mode (Gemini):** Disabled by default; requires explicit opt-in and user API key (`x-goog-api-key` header). Context is bounded (max 5 sources) and sanitized against prompt injection (`src/ai/prompt-guard.ts`).

# Roadmap

## Completed in `v0.1.0` & `v0.2.0`
- WXT Manifest V3 extension foundation, origin-authorized cross-context RPC, CSP-compliant offscreen WASM SIMD (`24.1 ms` p50) + WebGPU fallback
- Privacy-first capture engine with Readability + structured fallback, SPA tracking, sensitive-domain exclusions, hidden-DOM / `contenteditable` filtering
- Dexie v2 IndexedDB storage, content-hash deduplication, crash-recoverable indexing queue, hybrid BM25 + 384-d vector RRF retrieval, local extractive & opt-in Gemini Ask AI

## Completed in `v0.3.0`
- **Source Code Audit (`docs/CODE_AUDIT.md`):** Fixed deleted-memory response body redaction, computed stylesheet hidden DOM & `[role="textbox"]` exclusion, sanitized `TOGGLE_SITE_RECORDING` responses, and `pagehide` timer cleanup.
- **Multilingual Semantic Search:** Optional `Xenova/multilingual-e5-small` (~113 MB, MIT base, `query:`/`passage:` prefixes, strict model-isolated vector search, durable `reembed_document` migration), improving 34-query Hindi/Hinglish Hybrid Recall@5 from `70.6% -> 100.0%`.
- **Intelligent Search Ranking:** Hinglish & local-TZ date/range parsing, `before lunch` soft window, quoted exact phrases, entity/domain boosts, coverage-scaled RRF, calibrated per-model semantic confidence floors, and concise `matchReasons` UI tags.
- **PDF Memory Support:** Local `pdfjs-dist` (`legacy/build` + local `pdf.worker.min.mjs`) extraction for local `.pdf` uploads & cookieless public URLs (`25 MB` / `120 pages` limits), page-numbered chunks & citations (`p. N`), scanned/password detection, cascading delete.
- **Omnibox (`rw`):** Debounced keyword address bar search with XML-safe escaping, stale cancellation, and safe HTTP(S) navigation.
- **Smart Collections & Topic Clustering (Dexie `v3`):** Manual collections, merge/rename/search-inside UI, non-destructive deletion, and incremental cosine centroid auto-clustering.
- **Portable Backup & Restore:** `rewind-backup` v1 JSON export/import with optional vectors & conversations, prototype-pollution & URL guards, import preview, merge policies, and background queue re-indexing.
- **Browsing Session Reconstruction:** On-demand temporal + domain/semantic session reconstruction (`Visits | Sessions` toggle) with selective multi-tab reopen confirmation.

## Deferred P2 Engineering Backlog (Post-`v0.3.0`)
- **Encrypted Memory Vault (ADR):** Requires audited PBKDF2/Argon2 session key derivation + encrypted payload blobs *plus* blinded/client-encrypted search index strategy (encrypting document text while leaving cleartext BM25/vector tables reveals browsing content; deferred rather than shipping cosmetic encryption).
- **Local Generative LLM:** `LanguageModel` API remains `unavailable` in Playwright Chromium / `absent` in Edge & Brave; re-evaluate when desktop Chrome ships stable built-in Gemini Nano or WebGPU WebLLM download UX is justified.
- **50,000-Document Scale & Approximate Vector Index (ANN/HNSW):** Evaluate PQ/HNSW if user corpora regularly exceed 25k–50k indexed chunks.
- **Personal Knowledge Graph & Page Version Diffs:** Optional future P2 layers building atop `collections` and `contentHash` change history.

# Changelog

## [0.3.0] - 2026-12-13
### Intelligence & Multilingual Upgrade
- Added optional local `Xenova/multilingual-e5-small` (~113 MB quantized ONNX, MIT base license, 384-d) with `query: ` / `passage: ` prefixes and strict model-isolated vector filtering, raising real Chromium 108-doc / 34-query Hindi & Hinglish Hybrid Recall@5 from **73.5% -> 100.0%** (Held-out 10-query Recall@5 **50.0% -> 100.0%**, MRR **0.900**) while preserving English Recall@5 **100.0%**.
- Added durable `migrateEmbeddingModel()` queue migration (`reembed_document` jobs) that preserves all documents, visits, settings, and keyword search while re-embedding asynchronously.
- Upgraded `parseNaturalLanguageQuery()` and `fuseResultsRrf()` with Hinglish & local-timezone date range parsing (`aaj`, `kal`, `parso`, `pichle hafte`, `between YYYY-MM-DD and YYYY-MM-DD`, `before lunch` soft window), quoted exact phrases, entity/domain boosts, query-coverage lexical scaling, calibrated per-model semantic confidence floors, and concise `matchReasons` UI tags.

### New Product Capabilities
- **PDF Memory Support:** Added local `pdfjs-dist` (`legacy/build` + local `pdf.worker.min.mjs`) extraction for user-selected local `.pdf` files and cookieless public HTTP(S) PDF URLs (`25 MB` / `120 pages` limits), page-numbered chunking & search/Ask AI page citations (`p. N`), password/malformed rejection, scanned-PDF detection, and cascading delete.
- **Omnibox (`rw`):** Added Chrome omnibox `rw` integration with 110ms debounce, XML-safe suggestion escaping, stale-query cancellation, safe HTTP(S) navigation validation, and `?q=` sidepanel fallback.
- **Smart Collections & Topic Clustering (Dexie `v3`):** Added `collections` and `collectionItems` tables with manual collections, rename/merge/search-inside support, delete-collection-without-deleting-memories guarantee, and incremental cosine centroid auto-clustering.
- **Portable Backup & Restore:** Added `rewind-backup` v1 JSON export/import with optional embeddings & conversations, strict prototype-pollution and URL-scheme validation, record caps, import preview, merge/skip policies, and background re-embedding on restore.
- **Browsing Session Reconstruction:** Added on-demand session reconstruction (`Visits | Sessions` toggle in Timeline) grouping consecutive visits by temporal gaps and domain/semantic continuity with selective multi-tab reopen confirmation.

### Security Audit & Cross-Browser Polish
- Resolved source audit findings (`docs/CODE_AUDIT.md`): redacted conversation response text excerpts (not only `citations[]`) when source documents are deleted, excluded computed stylesheet `display:none`/`visibility:hidden` and `[role="textbox"]` elements before capture, sanitized `TOGGLE_SITE_RECORDING` settings responses, and cleared content-script timers on `pagehide`.
- Verified `320px–500px` zero-overflow side panel layouts across Search, Ask AI, Topics, Timeline, Sessions, and Settings, plus automated E2E in Playwright Chromium (`159`), Microsoft Edge (`Edg/159`), and Brave.

## [0.2.0] - 2026-12-13
### Security & Data Integrity
- Enforced origin-aware cross-context sender authorization (`isAuthorizedSenderForRequest`) restricting webpage content scripts strictly to `CAPTURE_PAGE` and `GET_RECORDING_STATE`.
- Moved optional Gemini API keys to `chrome.storage.session` by default (cleared on browser close), with explicit user opt-in for optional IndexedDB persistence, and stripped API keys from `GET_SETTINGS` responses and error strings.
- Removed `<all_urls>` `web_accessible_resources` exposure from `manifest.json`.
- Excluded `[contenteditable]`, `[hidden]`, `[aria-hidden="true"]`, inline `display:none`/`visibility:hidden`, and `.sr-only` elements from page extraction.
- Added HTTP(S) protocol verification (`isSafeHttpUrl`) on all UI link navigation handlers.
- Scrubbed citations referencing deleted documents inside `deleteDocumentCascade()`.
- Replaced `setTimeout` test sleeps in `DurableIndexingQueue` tests with an injected deterministic clock (`nowFn`).

### AI Inference, Performance & Bundle Optimization
- Fixed ONNX Runtime Web `.asyncify` factory/binary routing (`webgpuInit` support + WASM SIMD) and verified end-to-end `Xenova/all-MiniLM-L6-v2` inference and offline caching in isolated Chromium.
- Switched primary local inference backend to WASM SIMD (`24.1 ms` p50 single-query embed, `38.8 docs/s` batch) after empirical Chromium benchmarking showed 5x lower latency than WebGPU (`181.3 ms` p50) on 22M-param short sequences.
- Pruned duplicate Vite `assets/ort-wasm*.wasm` and unused JSEP/base WASM binaries, cutting unpacked extension size by **60.4%** (`70.61 MB` -> `27.98 MB`).
- Raised semantic vector `minScore` threshold (`0.12` -> `0.22`) to curb false semantic hits on zero-result queries.

### UI & Release Readiness
- Added stale-response guard (`searchSeq`) in `useRewindStore`, unobtrusive model status banner in Search, single-line `Local Extractive` badge, and safe inline bold rendering in `AskAiView`.
- Added real Chromium 100-doc / 62-query relevance evaluation, cross-browser Edge/Brave E2E verification, troubleshooting guide, beta testing guide, and issue templates.

## [0.1.0] - 2026-12-13
### Added
- Initial WXT Manifest V3 build, privacy-first capture engine, Dexie v2 storage, hybrid BM25+vector RRF search, local extractive & opt-in Gemini Ask AI, and test suites.

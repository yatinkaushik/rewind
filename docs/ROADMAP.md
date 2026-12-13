# Roadmap

## Completed in `v0.1.0` & `v0.2.0`
- WXT Manifest V3 extension foundation, origin-authorized cross-context RPC, CSP-compliant offscreen WASM SIMD (`24.1 ms` p50) + WebGPU fallback
- Privacy-first capture engine with Readability + structured fallback, SPA tracking, sensitive-domain exclusions, hidden-DOM / `contenteditable` filtering
- Dexie v2 IndexedDB storage, content-hash deduplication, crash-recoverable indexing queue, hybrid BM25 + 384-d vector RRF retrieval, local extractive & opt-in Gemini Ask AI

## Completed in `v0.3.0`
- Independent Source Code Audit (`docs/CODE_AUDIT.md`) resolving deleted-memory text leaks, computed CSS-hidden DOM exclusion, and sender/settings hygiene
- Optional local multilingual semantic search (`Xenova/multilingual-e5-small`), Hinglish & local-TZ ranking upgrades (`100%` Recall@5 across 34 Hindi/Hinglish queries)
- Local & public HTTP(S) PDF indexing (`pdfjs-dist`), `rw` address bar omnibox, Dexie `v3` smart collections & clustering, portable backup/restore, and browsing session reconstruction

## Completed in `v0.4.0`
- **Advanced Conversational Memory:** Context-aware follow-up reference resolution (`"the second one"`, `"other company"`, `"that article"`), bounded history (`8` msgs), source deduplication, conversation rename, and post-deletion citation redaction.
- **Related Memories & Local Knowledge Graph (Dexie `v4`):** Incremental bounded graph (`<=8` edges/doc, `<=12k` total) linking entities, model-compatible vectors, collections, domains, and sessions with inline explanation drawers in Search.
- **Page Version Tracking (Dexie `v5`):** Content-hash revisit change detection, line/sentence diff viewer in Timeline, configurable `maxVersionsPerDoc` cap, storage budget accounting, cascading delete, and backup compatibility.
- **Large-Scale Chromium Evaluation (10k / 25k / 50k synthetic docs):** Measured exact retrieval `p95` (`191.2 ms` -> `324.6 ms` -> `543.6 ms`) and `O(1)` incremental clustering (`11.4–23.2 ms`).
- **Encrypted Memory Vault Design:** Completed full security specification in `docs/ENCRYPTED_VAULT_DESIGN.md` (not yet implemented).

## Deferred Engineering Backlog (Post-`v0.4.0`)
- **Encrypted Memory Vault Implementation (`schema v6`):** Implement PBKDF2/Argon2id + AES-GCM-256 + HKDF-HMAC blinded search indexes per [docs/ENCRYPTED_VAULT_DESIGN.md](docs/ENCRYPTED_VAULT_DESIGN.md).
- **Optional Scanned PDF OCR (`Tesseract.js`):** Deferred due to ~15–30 MB WASM + language data asset size and MV3 Blob-worker CSP restrictions requiring explicit local asset bundling.
- **Quantized Int8 / ANN Vector Index:** Deferred until user libraries exceed ~40,000+ chunks where exact float32 `p95` passes `500 ms`.
- **Local Generative LLM:** `LanguageModel` API remains `unavailable` in Chromium and `absent` in Edge/Brave; re-evaluate when desktop Chrome ships built-in Gemini Nano stably.

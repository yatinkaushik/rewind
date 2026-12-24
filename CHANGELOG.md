# Changelog

## [0.7.1-rc.1] - 2026-12-24
### Real-World Beta Bug Fixes (Brave Field Report)
- **RW-001 — Batched Offscreen Embedding & Semantic Index Repair ([src/entrypoints/background.ts](src/entrypoints/background.ts), [src/db/repository.ts](src/db/repository.ts), [src/db/queue.ts](src/db/queue.ts)):** Fixed silent indexing stalls on large multi-chunk pages (`> 64` chunks, e.g., 93-chunk Wikipedia articles) where unbatched `OFFSCREEN_EMBED_TEXTS` messages exceeded `validateRuntimeRequest`'s `64`-text cap and exhausted queue retries permanently. Added 16-chunk IPC batching inside `embedTextsViaOffscreen()`, multi-slice queue draining (`drainEmbeddingQueue()`), automatic startup/warmup backfill & recoverable-failure recovery (`enqueueMissingEmbeddings()`), Vault-safe privacy-sanitized `IndexingDiagnostics`, and a non-destructive **Repair Semantic Index** action in Settings & Search.
- **RW-003 — Private AI Conversation Exclusions & Confirmed Domain Deletion ([src/privacy/sensitive-rules.ts](src/privacy/sensitive-rules.ts), [src/components/SettingsView.tsx](src/components/SettingsView.tsx)):** Excluded major private AI chat services (`chatgpt.com`, `chat.openai.com`, `claude.ai`, `gemini.google.com`, `bard.google.com`, `copilot.microsoft.com`, `perplexity.ai`, `poe.com`, `chat.deepseek.com`, `chat.mistral.ai`, `grok.com`, `character.ai`, `pi.ai`, `aistudio.google.com`, `notebooklm.google.com`, `console.anthropic.com`) plus workspace paths on shared hosts (`platform.openai.com`, `github.com/copilot`, `huggingface.co/chat`, `bing.com/chat`, `x.com/i/grok`) while keeping public documentation (`platform.openai.com/docs`, `docs.anthropic.com`, `docs.perplexity.ai`) capturable. Added explicit user-confirmed cascading domain cleanup (`COUNT_DOMAIN_MEMORIES` / `DELETE_DOMAIN_MEMORIES` -> `deleteDomainCascade()`).
- **RW-004 — Synchronized Model & Coverage Status ([src/ai/embeddings.ts](src/ai/embeddings.ts), [src/entrypoints/offscreen/main.ts](src/entrypoints/offscreen/main.ts), [src/state/useRewindStore.ts](src/state/useRewindStore.ts), [src/components/SearchView.tsx](src/components/SearchView.tsx)):** Added `OFFSCREEN_GET_STATUS` live worker synchronization after MV3 service-worker suspension, emitted cached `init()` status updates, broadcast `OFFSCREEN_MODEL_STATUS` and `INDEXING_STATUS_BROADCAST` events across all views, and replaced stale Search banners so Search, Ask AI, and Settings consistently reflect live readiness and chunk coverage.
- **RW-005 — Safe HTML Entity Normalization ([src/capture/text-normalizer.ts](src/capture/text-normalizer.ts), [src/capture/extractor.ts](src/capture/extractor.ts), [src/search/rrf.ts](src/search/rrf.ts)):** Safely decodes single/double-escaped HTML entities (`&lt;`, `&gt;`, `&amp;lt;`, numeric code points) and strips tag markup inside JSON-LD (`JobPosting`), metadata descriptions/titles, and rendered search snippets without evaluating untrusted HTML or mangling numeric comparisons (`< 500`).
- **RW-006 — Narrow Side-Panel Layout Fixes (`320–520 px`) ([src/entrypoints/sidepanel/App.tsx](src/entrypoints/sidepanel/App.tsx), [src/components/SearchView.tsx](src/components/SearchView.tsx), [src/components/AskAiView.tsx](src/components/AskAiView.tsx), [src/components/SettingsView.tsx](src/components/SettingsView.tsx)):** Replaced overflowing `whitespace-nowrap` 5-column nav cells with adaptive vertical/horizontal compact tabs below `420 px`, added `min-w-0` / `flex-wrap` wrapping on headers and toolbars, and adjusted Settings grids for zero horizontal overflow and zero nav clipping across `320`, `360`, `400`, `480`, and `520 px`.
- **RW-002 — Calibrated Hybrid Relevance & Mixed-Domain Benchmark ([src/search/rrf.ts](src/search/rrf.ts), [src/search/tokenizer.ts](src/search/tokenizer.ts), [benchmarks/run-mixed-relevance-eval.mjs](benchmarks/run-mixed-relevance-eval.mjs)):** Scaled secondary metadata signals (`recency`, `visitCount`, `category`) down to true tie-breakers below RRF rank steps, replaced linear single-word keyword scaling (`0.65`) with power-law query coverage (`0.2 + 0.8 * coverage^1.4`), added calibrated continuous semantic confidence (`0.012 * semScore`) plus core-title entity coverage boosts, and added filler stopwords without dropping domain nouns. Measured **`100.0%` R@1 / `100.0%` R@3 / `100.0%` R@5 / `1.000` MRR** on the new 28-doc / 24-query real-ONNX mixed-domain suite (up from `50.0%` R@1 / `0.663` MRR under 25% stalled-embedding simulation) and raised unseen MiniLM held-out R@1 from `68.2% -> 72.7%` (`0.0%` false-positive rate).

### Release Package (`v0.7.1-rc.1`)
- Unpacked MV3 build (`.output/chrome-mv3/`): `30.13 MB` (`background.js`: `276.33 kB`)
- Distributable ZIP (`.output/rewind-extension-0.7.1-chrome.zip`): `7,597,780` bytes (`7.60 MB`), SHA-256 `3E57E962B7121B3E4DAFEE8BBD6BC2F27C95757B991B53E01FB34909C182FBE7`.
- Verified `pnpm typecheck` (`0` errors), `pnpm test` (`20/20` files, `84/84` passed), `pnpm test:e2e` (`4/4` Playwright specs passed incl. real ONNX >64-chunk repair & offline inference), `pnpm audit --prod` (`0` vulnerabilities), and automated Edge `Edg/159` + Brave `159` `320–520 px` checks.

## [0.7.0-rc.1] - 2026-12-23
### Public Repository, CI & Release Hygiene
- **Repository Documentation & Legal:** Added [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md), [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md), expanded [README.md](README.md) with problem statement, Mermaid architecture, retrieval/privacy/encryption breakdown, synthetic screenshots, browser compatibility matrix, honest limitations, and maintainer contact details.
- **GitHub Actions CI ([.github/workflows/ci.yml](.github/workflows/ci.yml)):** Least-privilege `contents: read` workflow running `pnpm audit --prod`, `pnpm typecheck`, `pnpm test`, `pnpm build`, `pnpm zip`, Playwright Chromium `--with-deps` + `xvfb-run` E2E tests, and `.zip` artifact retention.
- **`.gitignore` Hardening:** Added explicit exclusions for local DB artifacts (`*.db`, `*.sqlite*`), `.rwvault`/`.rwbackup` dumps, `*.log`, `*.zip`, `.cache/`, `.vscode/`, and `.idea/`.
- **Release Package (`v0.7.0-rc.1`):** `.output/rewind-extension-0.7.0-chrome.zip` (`7,591,645` bytes / `7.59 MB`), SHA-256 `72a95df62f47be66ee4fe857e4fdb80b976ec5c53ab9ae5993d405c1e2521f68`. (Preserved existing `v0.7.0` tag untouched at `2dd7c63`.)

## [0.7.0] - 2026-12-15
### Security Hardening & Adversarial Vault Review (`docs/VAULT_SECURITY_REVIEW.md`)
- **Lock-Epoch Concurrency & IPC Guards (`VSR-001`, `VSR-002`):** Added monotonic `VaultManager.lockEpoch` checked across async `SEARCH_MEMORIES`, `ASK_AI` (plus `AbortController` bound to `onLock()`), `EXPORT_DATA`, `EXPORT_ENCRYPTED_BACKUP`, `RESTORE_ENCRYPTED_BACKUP`, `INDEX_PDF_DOCUMENT`, `DurableIndexingQueue`, and `restorePortableBackup` batches. Added Zustand `vaultEpoch` tracking in `useRewindStore` so stale runtime responses never repopulate cleared UI state after lock.
- **Lifecycle Serialization, Key Hygiene & Locked Settings (`VSR-003`–`VSR-005`):** Serialized all vault header/migration transitions via `withLifecycleLock`, ensured aborted/failed migrations clear `this.keys = null` from memory, verified `db.settings` encryption inside `inspectUnencryptedRecordsCount()`, restricted locked `updateSettings` strictly to `theme`, and broadcast vault status on factory reset.
- **Backup Bounds & Adversarial Tests (`VSR-006`, `VSR-007`):** Expanded `hasUnsafeProtoKeys()` to inspect full arrays and reject nesting depth `> 16`, lowered `.rwvault` accepted KDF upper bound to `1,000,000` PBKDF2 iterations, stripped untrusted `enc` fields on import, and added 8 adversarial regression suites + multi-table canary persistence sweeps in `tests/security/vault-adversarial.test.ts`.

### Reliability, Performance & Search Calibration
- **Per-Document Serialized Captures (`src/db/repository.ts`):** Added `withDocumentWriteLock` around `upsertCapturedPage` and `deleteDocumentCascade` so concurrent tabs visiting the same URL preserve exact `visitCount` increments without race conditions; refined INT8 & graph storage byte accounting.
- **Faster Reversible Vault Disablement (`src/db/vault-manager.ts`):** Replaced 400 sequential per-document `keywordIndex` deletes inside `runDecryptMigrationLoop` with batched `.anyOf().delete()`, cutting 5,000-doc multi-chunk Vault disable latency by **33.7%** (`67.32 s -> 44.61 s`).
- **Held-Out Relevance & Confidence Calibration (`src/ai/constants.ts`, `src/search/rrf.ts`):** Raised `multilingual-e5-small` `minSemanticScore` from `0.72 -> 0.81` after held-out zero-result trap evaluation, eliminating unrelated false positives (`100% -> 0.0%` false-positive rate) while raising unseen held-out `Recall@1` (`68.2% -> 81.8%`), `Recall@5` (`90.9%`), and `nDCG@5` (`0.866`) with `0.0%` regression on the 34-query primary multilingual benchmark (`100.0%` Recall@5, `0.907` MRR); added exact long-title (`>= 28` chars) cross-domain near-duplicate suppression.
- **Deterministic Stress Suite & UI Polish (`tests/integration/stress-reliability.test.ts`, `src/assets/tailwind.css`):** Added 7 deterministic concurrency/backoff/model-switch/quota/retention stress tests, contract/abort tests for `local-llm.ts` (`3/3`), Devanagari font fallback, accessible `:focus-visible` outlines, and `320–500 px` zero-overflow verification.

### Release Package (`v0.7.0`)
- Unpacked MV3 build (`.output/chrome-mv3/`): `30.11 MB` (`background.js`: `264.62 kB`)
- Distributable ZIP (`.output/rewind-extension-0.7.0-chrome.zip`): `7,591,635` bytes (`7.59 MB`), SHA-256 `8408CCDEC50A9EDF4C7D0F3C3EE503A3D2CFCAECCEB8D4E44619F76B859A4A64`.

## [0.6.0] - 2026-12-15
### Performance & 100k Scalability
- **INT8 Scalar Vector Quantization (`src/search/quantization.ts`):** Added symmetric per-vector `int8_q1` quantization (`384B + scale` vs `1,536B` Float32, ~4x smaller vectors on disk & in Vault ciphertext) plus packed contiguous `Int8Array` matrix cache (`VectorIndexCache` up to `120,000` vectors) and optional Stage-2 exact Float32 reranking.
- **Verified Zero Relevance Loss on Real Production Models:** Chromium WASM eval showed **100.0% top-5 agreement** on 100 English docs / 51 queries (`Xenova/all-MiniLM-L6-v2`: `100.0%` R@5, `0.967` MRR matching Float32 baseline) and **98.8% top-5 agreement** on 108 docs / 34 multilingual queries (`Xenova/multilingual-e5-small`: `97.1%` R@5 semantic, `0.945` MRR matching Float32 baseline).
- **BM25 & 100,000-Document Chromium Scalability:** Eliminated per-document `Set` allocations (bitmask term coverage) and added bounded LRU `KeywordPostingCache` invalidated on mutations/lock; real Chromium benchmarks dropped warm `p95` to **`28.9 ms` @ 10k**, **`114.0 ms` @ 25k**, **`222.6 ms` @ 50k**, and **`300.2 ms` @ 100k docs** (`46.16 MB` packed vector RAM, `108.65 MB` JS heap), confirming HNSW/ANN is unnecessary up to 100k docs.

### Intelligence & UX Upgrades
- **Negative Domain & Source Filters (`src/search/query-parser.ts`, `src/search/hybrid-search.ts`):** Added `-domain.tld` / `-site:domain.tld`, `type:pdf` / `in:pdf`, and `-pdf` filters plus Source type selector in Search filters.
- **Cross-URL Near-Duplicate Suppression (`src/search/rrf.ts`):** Suppresses repeated `canonicalUrl`, identical `contentHash`, and `(domain + title)` print/tracking variants post-ranking.
- **Collection-Scoped Ask AI & Optional Built-in Chrome AI (`src/ai/local-llm.ts`):** Added topic-scoped **Ask AI** directly from Collections, optional capability-gated Chrome Built-in AI (`LanguageModel` API with untrusted-data framing & automatic `local_extractive` fallback), and `/` / `Ctrl+K` quick focus shortcut.

## [0.5.0] - 2026-12-15
### Security & Privacy (Encrypted Memory Vault)
- **Optional Encrypted Memory Vault (`schema v6`, `src/crypto/vault-crypto.ts`, `src/db/vault-manager.ts`):** PBKDF2-SHA256 (`600,000` iter) + AES-GCM-256 master key wrapping, optional one-time 256-bit Recovery Key, HKDF-SHA256 `extractable: false` subkeys (`encKey`, `idxKey`), fresh 96-bit IV + table/ID AAD per record, HMAC-SHA-256 blinded `keywordIndex` & `blockedDomains`.
- **Fail-Closed Volatile Key Lifecycle:** Unlocked keys live exclusively in service worker RAM; locks automatically on SW sleep, browser restart, inactivity timeout, or manual Lock; wipes UI/vector caches & session API keys; pauses capture/queue/omnibox/search/Ask AI/exports while locked.
- **Crash-Safe Resumable `v5 -> v6` Migration:** Quota-checked, O(N) `primaryKeys` batched migration with pre-wipe decryption round-trip check, crash recovery (`resumeEncryptMigration`), and reversible `disableVaultAndDecrypt`.
- **Portable `.rwvault` Encrypted Backups (`src/db/encrypted-backup.ts`):** AES-GCM-256 encrypted export/restore with independent passphrase, full authenticated header AAD, strict KDF/size/depth caps, authenticated preview before commit, and API-key exclusion.

## [0.4.0] - 2026-12-13
### Advanced Memory Intelligence
- **Context-Aware Conversational Memory (Ask AI):** Added follow-up reference resolution ([src/ai/conversation-context.ts](src/ai/conversation-context.ts)) resolving ordinals (`"the second one"`, `"first result"`), alternatives (`"what about the other company?"`), and anaphora (`"that article"`, `"tell me more"`) against prior citations; bounded prompt history (`<= 8` messages), source deduplication, inline conversation rename (`RENAME_CONVERSATION`), and PDF page citation links (`#page=N`).
- **Related Memories & Lightweight Local Knowledge Graph:** Upgraded Dexie schema to `v4` (`graphEdges`), connecting pages via technical/named entities, model-compatible vector similarity, collections, domains, and ±40m browsing session windows (`<= 8` edges/doc, `<= 12,000` global edges, zero full-corpus scans, cascading delete cleanup, inline **Related** drawer in Search cards).
- **Page Version Tracking & Diffs:** Upgraded Dexie schema to `v5` (`documentVersions`), capturing snapshots strictly when `contentHash` changes on user revisits (zero background polling), line/sentence diff computation ([src/capture/version-diff.ts](src/capture/version-diff.ts)), configurable `maxVersionsPerDoc` (default `5`), storage budget accounting, cascading deletion, backup compatibility, and expandable Timeline diff UI.
- **Large-Scale Chromium Benchmarking (Synthetic 10k / 25k / 50k):** Measured real Chromium LevelDB + `VectorIndexCache` retrieval (`p95`: `191.2 ms` @ 10k, `324.6 ms` @ 25k, `543.6 ms` @ 50k) and incremental clustering (`11.4–23.2 ms` p50), confirming exact search stays sub-350ms through 25k docs.
- **Encrypted Vault Design Specification:** Authored [docs/ENCRYPTED_VAULT_DESIGN.md](docs/ENCRYPTED_VAULT_DESIGN.md) covering PBKDF2/Argon2id + AES-GCM-256 + HKDF-HMAC blinded search indexes, key lifecycle, `v5 -> v6` migration, and testing gates (not yet implemented).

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

# Roadmap

## Completed (`v0.1.0` – `v0.6.0`)
- **`v0.1.0`–`v0.2.0`:** WXT Manifest V3 extension foundation, origin-authorized cross-context RPC, CSP-compliant offscreen WASM SIMD (`24.1 ms` p50) + WebGPU fallback, privacy-aware Readability + fallback capture, sensitive exclusions, Dexie persistence, hybrid BM25 + 384-d cosine RRF retrieval, local extractive & opt-in Gemini Ask AI.
- **`v0.3.0`:** Source code audit (`docs/CODE_AUDIT.md`), optional local multilingual embeddings (`Xenova/multilingual-e5-small`), Hinglish/Hindi ranking & temporal expressions, local/public PDF indexing (`pdfjs-dist`), `rw` Chrome omnibox integration, smart auto/manual collections, portable `.rwbackup` restore, browsing session reconstruction.
- **`v0.4.0`:** Context-aware conversational memory, local knowledge graph & Related Memories, Dexie `v5` page version diffs, 10k/25k/50k scalability benchmarks, and encrypted vault architecture specification (`docs/ENCRYPTED_VAULT_DESIGN.md`).
- **`v0.5.0`–`v0.6.0`:**
  - **Encrypted Memory Vault (Dexie `v6`):** Optional AES-GCM-256 + PBKDF2-SHA256 (`600,000` iterations) + HKDF-SHA256 subkeys, volatile RAM-only keys, HMAC-blinded keyword index, resumable crash-safe `O(N)` `primaryKeys` migration, and portable `.rwvault` encrypted backups.
  - **INT8 Scalar Vector Quantization & 100k Scale:** `int8_q1` cuts persisted vector bytes by ~74% with 0.0% Recall@5 loss on English (`100.0%`) & Hindi/Hinglish (`97.1%` semantic / `100.0%` hybrid), scaling exact hybrid retrieval in Chromium to `300.2 ms` p95 at 100k single-vector documents.
  - **Negative Domain/PDF Filters & Cross-URL Near-Duplicate Suppression.**

## Completed in `v0.7.0-rc`
- **Adversarial Vault Security Hardening (`docs/VAULT_SECURITY_REVIEW.md`):**
  - Monotonic `lockEpoch` checks across async Search, Ask AI (`AbortController`), Indexing Queue, PDF indexing, and Backup Restore (`VSR-001`).
  - Zustand `vaultEpoch` gate rejecting late IPC payloads after Vault lock (`VSR-002`).
  - `withLifecycleLock` serializing concurrent Vault lifecycle calls (`VSR-003`), strict key cleanup & `O(N)` `primaryKeys` disablement (`VSR-004`), locked `updateSettings` hardening (`VSR-005`), full-array prototype scanning + 1M `.rwvault` KDF bound (`VSR-006`).
- **Large Multi-Chunk Encrypted Migration & Held-Out Relevance:**
  - Benchmarked full multi-chunk (`~2.33 chunks/doc`) encrypted migration at 1k / 5k / 10k+ scale in Chromium.
  - Added genuinely held-out 22-query + 4 zero-result-trap evaluation, uncovering & fixing `multilingual-e5-small` base cosine false positives (`minSemanticScore: 0.72 -> 0.81`, reducing zero-result false positives from `100% -> 0%` while improving held-out nDCG@5 `0.793 -> 0.866`) and long-title cross-domain near-duplicate collapse.
- **Deterministic Reliability & Concurrency Hardening (`tests/integration/stress-reliability.test.ts`):**
  - Serialized per-document writes (`withDocumentWriteLock`) eliminating lost `visitCount` increments under concurrent tabs visiting the same URL, plus INT8/graph storage accounting improvements and focus/Devanagari UI polish.

## Deferred Engineering Backlog (Post-`v0.7.0`)
- **Manual Desktop Google Chrome Toolbar Verification & Beta Feedback Cycle:** Verify unpacked side panel shortcut, native toolbar pinning, and `rw` omnibox interaction interactively on branded desktop Chrome prior to tagging `v1.0.0`.
- **Actual Local Generative LLM Runtime:** Chrome Built-in AI (`window.LanguageModel`) remains absent/unavailable across Chromium `159`, Chrome `158`, and Edge `159` isolated test profiles on this workstation (`hasLM: false`). Adapter and contract tests (`tests/unit/local-llm.test.ts`) remain ready for browsers where Gemini Nano is provisioned.
- **Optional Scanned PDF OCR (`Tesseract.js`):** Deferred to avoid shipping ~30.6 MB unpacked WASM multi-core assets / external `.traineddata` downloads before real beta demand justifies the footprint & offscreen canvas pipeline.
- **Salted HMAC Document IDs (`VSR-R1`):** Replace deterministic `doc_${sha256(url)}` IDs when Vault is enabled so offline disk adversaries cannot test candidate URLs for existence.

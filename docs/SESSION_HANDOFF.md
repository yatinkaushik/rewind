# Rewind Session Handoff

**Current Version:** `v0.6.0` (Security Hardening, INT8 100k Scalability & Intelligence Release)
**Branch:** `main`
**Dexie Schema:** `v6`

## Summary of Verified Session 5 Deliverables
1. **P0 — Encrypted Memory Vault & `.rwvault` Encrypted Backup (`src/crypto/vault-crypto.ts`, `src/db/vault-manager.ts`, `src/db/encrypted-backup.ts`):**
   - Optional AES-GCM-256 + PBKDF2-SHA256 (`600,000` iter) + HKDF-SHA256 subkeys (`encKey`, `idxKey`), per-record AAD, optional 256-bit Recovery Key, volatile service-worker key lifecycle, fail-closed pause while locked, O(N) `primaryKeys`-batched crash-safe migration/disablement, and `.rwvault` encrypted backup/restore.
   - Verified across 25-case Vitest security suite (`tests/security/vault.test.ts`), real Chromium UI E2E (`tests/e2e/extension.spec.ts`), Edge, and Brave (`benchmarks/cross-browser-verify.mjs`).
2. **P1 — INT8 Scalar Vector Quantization & 100k Scale (`src/search/quantization.ts`, `src/search/vector.ts`, `src/search/bm25.ts`):**
   - Persisted `int8_q1` (~74% vector storage savings) + flat contiguous `Int8Array` matrix cache (`VectorIndexCache`) + bitmask BM25 scoring & `KeywordPostingCache`.
   - Zero recall loss verified on real ONNX `all-MiniLM-L6-v2` (51 queries, `100.0%` R@5) and `multilingual-e5-small` (34 queries, `97.1%` R@5 semantic).
   - Chromium 100k benchmark: `28.9 ms` p95 @ 10k, `114.0 ms` p95 @ 25k, `222.6 ms` p95 @ 50k, `300.2 ms` p95 @ 100k (`46.16 MB` vector cache RAM). HNSW/ANN empirically omitted.
3. **P2 — Memory Intelligence & UI Hardening (`src/ai/local-llm.ts`, `src/search/query-parser.ts`, `src/search/rrf.ts`):**
   - Added negative domain (`-domain.tld`, `-site:...`) & PDF/web (`type:pdf`, `-pdf`) filters, cross-URL near-duplicate suppression, collection-scoped Ask AI, optional capability-gated Chrome `LanguageModel` local generative adapter (`local_extractive` fallback), and `320px` zero-overflow UI audit across Edge/Brave.
4. **P3 — Release Verification (`v0.6.0`):**
   - `pnpm typecheck`: 0 errors.
   - `pnpm test`: 16/16 files, 58/58 tests passed.
   - `pnpm test:e2e`: 3/3 Playwright E2E specs passed (including real local MiniLM offline verify & Vault E2E).
   - `pnpm audit --prod`: No known vulnerabilities found.
   - Release package: `.output/rewind-extension-0.6.0-chrome.zip` (`7,590,519` bytes, SHA-256 `3660CD0E70E12CE4871C0E94A292F7400856BFA05F95C048F2FEE641DCC3B2EE`).

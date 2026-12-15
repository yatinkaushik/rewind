# Rewind Session Handoff

**Current Version:** `v0.5.0` (Encrypted Memory Vault & Encrypted Backup Milestone)
**Database Schema Version:** Dexie `v6` (backward-compatible non-destructive upgrade from `v5`)

## Completed Milestones
- **v0.1.0–v0.4.0:** Manifest V3 WXT extension, local-first privacy capture & domain exclusions, Dexie schema, durable indexing queue, real local MiniLM & `multilingual-e5-small` ONNX/WASM embeddings, BM25 + Cosine + RRF hybrid search, query intent/temporal reranker, PDF extraction & page citations, Chrome omnibox (`rw`), smart auto-collections, browsing sessions, knowledge graph, page version diffs, portable `.json` backup, Ask AI (local extractive + optional Gemini opt-in).
- **v0.5.0 (P0 Security & Privacy):**
  - Optional **Encrypted Memory Vault** (`src/crypto/vault-crypto.ts`, `src/db/vault-manager.ts`):
    - PBKDF2-SHA256 (`600,000` iterations) + random 256-bit Master Secret wrapped via AES-GCM-256 + optional one-time 256-bit Recovery Key (never persisted in plaintext).
    - HKDF-SHA256 domain-separated `extractable: false` subkeys (`encKey` AES-GCM-256, `idxKey` HMAC-SHA-256).
    - Per-record CSPRNG 96-bit IVs and AAD (`rewind:v6:<table>:<recordId>`).
    - Full table encryption (`documents`, `visits`, `chunks`, `embeddings`, `keywordIndex` with HMAC-blinded keys, `collections`, `collectionItems`, `graphEdges`, `documentVersions`, `blockedDomains`, `conversations`, `messages`, sensitive `settings`).
    - All Web Crypto codecs execute outside Dexie IDB transactions.
    - Volatile SW RAM key lifecycle: auto-locks on SW termination, browser restart, inactivity timeout, or manual Lock; fail-closed rejection on capture, queue, omnibox, search, Ask AI, timeline, collections, graph, and export while locked.
    - Resumable, quota-checked, pre-wipe round-trip-verified `v5 -> v6` migration + crash recovery (`resumeEncryptMigration`) + reversible disablement (`disableVaultAndDecrypt`).
  - Portable **Encrypted Backup & Restore** (`src/db/encrypted-backup.ts`, `.rwvault` format `rewind-encrypted-backup` v1):
    - Independent passphrase, AES-GCM-256 with full header AAD, strict KDF/size/record/depth bounds, authenticated preview before commit, zero silent downgrade, API keys omitted.
  - **UI & Security Verification:**
    - `VaultLockView.tsx`, header Lock toggle, `SettingsView` Vault setup/recovery/change-pw/disable + `.rwvault` export/restore, `tests/security/vault.test.ts` (all assertions green), `docs/VAULT_SECURITY.md`, `docs/VAULT_MIGRATION.md`, `docs/VAULT_LIMITATIONS.md`.

## Next Active Work (Session 5)
1. **P1 Performance:** INT8 scalar vector quantization (`int8_q1`) + flat matrix search + 100k scalability profiling (`tests` + `benchmarks`).
2. **P2 Intelligence & UX:** Local generative AI & scanned PDF OCR feasibility triage, cross-URL duplicate detection, collection Ask AI & negative filters, UI accessibility review.
3. **P3 Hardening & Release:** Cross-browser verification, E2E Playwright, audit, final ZIP + SHA-256 + release documentation.

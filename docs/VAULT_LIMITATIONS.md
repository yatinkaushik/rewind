# Rewind Vault Known Limitations & Residual Risks (`v0.7.0`)

1. **Observable Metadata on Disk:**
   - Encrypted Vault hides content, URLs, titles, domains, timestamps (`0` stubs), vectors, persisted API keys, and chat logs, **but does not hide**:
     - Record counts per IndexedDB object store (`documents`, `visits`, `chunks`, `embeddings`, etc.).
     - Approximate ciphertext sizes (proportional to document/chunk size bucketed around 256-token chunks).
     - `indexingStatus`, `chunkCount`, and `embeddedChunkCount` progress counters.
     - Deterministic `doc_<24hex>` SHA-256 document IDs (retained across v5->v6 migration for referential consistency across 8 tables; an attacker with a known dictionary of exact URLs could test candidate SHA-256 hashes offline against IDs).
2. **Equality Leakage on Blinded Keyword Index (`HMAC-SHA-256`):**
   - `keywordIndex` keys are keyed HMAC-SHA-256 digests (`hmacBlindToken(idxKey, term)`) with encrypted `{ tf, titleTf, docLength }` payloads. An attacker inspecting static IndexedDB cannot reverse tokens to words, **but can observe how many distinct documents share the same unknown token digest** (token frequency/equality pattern).
3. **In-Memory Search While Unlocked:**
   - While unlocked, `VectorIndexCache`, `KeywordPostingCache`, and query evaluation keep decrypted vectors and candidate metadata in service worker memory. Memory inspection of an unlocked Chromium process can recover plaintext or vectors.
   - JavaScript / Web Crypto cannot guarantee immediate zeroization of temporary GC'd strings or `ArrayBuffer` copies beyond best-effort `zeroFill()` of raw typed arrays and releasing references (`this.keys = null`, `vectorCache.invalidate()`, `keywordCache.invalidate()`).
4. **MV3 Service Worker Lifecycle Trade-off:**
   - Because Rewind strictly refuses to persist unwrapped keys to `chrome.storage.session` or `localStorage`, normal Chromium service worker idle termination locks the Vault cleanly and requires re-entering the password when reopening Rewind. This favors confidentiality over convenience.
5. **Recovery Key Reuse Disclosure:**
   - Using the 256-bit Recovery Key re-wraps only your Vault password (`masterSecret` stays unchanged). Your Recovery Key remains valid until you disable and re-enable Vault encryption. Treat the Recovery Key like a spare master password and revoke/rotate by disabling & re-enabling Vault if ever exposed.
6. **Plaintext vs Encrypted Exports:**
   - Standard JSON exports (`Export JSON` / `.rwbackup`) contain plaintext browsing history and remain sensitive files. Users should prefer `.rwvault` (`Export Encrypted`) protected by AES-GCM-256.
7. **Forensic Erasure & External Audit:**
   - Logical IndexedDB overwrite/deletion cannot guarantee physical erasure against SQLite/LevelDB WAL compaction or SSD wear-leveling blocks.
   - Automated security suites (`tests/security/vault.test.ts` + `tests/security/vault-adversarial.test.ts`) validate our implementation (`docs/VAULT_SECURITY_REVIEW.md`), which has **not** yet undergone an external third-party cryptographic audit.

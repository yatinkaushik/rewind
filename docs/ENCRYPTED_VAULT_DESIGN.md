# Encrypted Memory Vault — Security Architecture Design (`v0.4+`)

> **Status:** Design Specification Only (NOT implemented in `v0.4.0`). Do not advertise Vault encryption as active until every security requirement and migration test below passes audit.

## 1. Threat Model & Trust Assumptions
- **Protected Against:** Offline inspection of browser profile directories, copied IndexedDB LevelDB files, exported JSON backups on shared/stolen storage media, and casual physical access to an idle browser profile while the Vault is locked.
- **Not Protected Against:** Active malware or compromised privileged OS processes reading extension memory while unlocked, malicious third-party browser extensions with elevated debugging access, or weak user passphrases.

## 2. Password-Derived Key Architecture
- **Key Derivation Function (KDF):**
  - Primary Web Crypto standard: **PBKDF2-HMAC-SHA-256** with `>= 600,000` iterations and a unique CSPRNG 16-byte salt stored in `schemaMeta`, OR **Argon2id** compiled via CSP-safe local WASM (`>= 64 MB` memory cost) if browser latency benchmarks on desktop CPUs remain `< 500 ms`.
- **Two-Tier Key Hierarchy:**
  1. **KEK (Key Encrypting Key):** Derived solely in memory from user passphrase + stored salt. Never persisted in IndexedDB, `localStorage`, or `chrome.storage`.
  2. **DEK (Data Encryption Key, AES-GCM-256):** Randomly generated `256-bit` key encrypted (`wrapKey`) by KEK (`vaultHeader` record in `schemaMeta`), enabling fast passphrase rotation without re-encrypting the entire database.
  3. **Search Index Subkey (`K_idx`):** Derived via **HKDF-SHA-256** (`info = "rewind-index-v1"`) from the DEK for keyed HMAC token blinding (`keywordIndex` blind tokens) so inverted terms are not stored in cleartext.

## 3. Authenticated Encryption (`AES-GCM-256`)
- Every sensitive record payload uses Web Crypto `crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData })`:
  - **Fresh 96-bit IV** generated per record encryption (`crypto.getRandomValues(new Uint8Array(12))`), never reused.
  - **AAD (Additional Authenticated Data):** Bind record `id` and table name (`"documents:" + docId`) into AAD to prevent record-swapping attacks across tables/IDs.

## 4. Key Lifecycle & Auto-Lock
- While unlocked, raw `CryptoKey` objects (extractable = `false`) reside strictly in MV3 Service Worker volatile memory (and optionally `chrome.storage.session` wrapped by an ephemeral session key if idle SW termination would otherwise force frequent re-unlocks—with configurable `"Strict RAM-only lock on SW sleep"` toggle).
- **Automatic Lock Triggers:**
  1. Configurable inactivity timer (`chrome.alarms`, default `15 minutes`).
  2. Explicit "Lock Vault" button in the Side Panel header.
  3. Browser shutdown / profile exit (`chrome.storage.session` cleared).
- On lock: clear in-memory `CryptoKey` references, purge plaintext decrypted entries in `VectorIndexCache` (`vectorCache.invalidate()`), and wipe decrypted React store state (`searchResults`, `timelineDocs`, `messages`, `collections`).

## 5. Encrypted Schema Surface (What Must Be Protected)
Encrypting `documents.text` alone while leaving cleartext titles, URLs, snippets, embeddings, and `keywordIndex` terms leaks browsing behavior. Complete vault encryption covers:
- **Encrypted Payloads (`ciphertext`, `iv`, `version`):** `documents` (`url`, `canonicalUrl`, `title`, `description`, `text`), `visits` (`url`, `referrerDomain`), `chunks` (`text`, `heading`), `documentVersions`, `collections` (`name`, `keywords`), `graphEdges` (`reasons`, `sharedEntities`), `conversations` (`title`), `messages` (`content`, `citations`), and optional `geminiApiKey`.
- **Embeddings:** Encrypt `Float32Array` chunk vectors (`AES-GCM` blob per chunk, loaded into RAM `VectorIndexCache` ONLY when unlocked).
- **Keyword Index (`keywordIndex`):** Store deterministic keyed HMAC-SHA-256 token digests (`HMAC-SHA256(K_idx, normalizedTerm)`) plus encrypted frequency/length payloads so exact-term BM25 lookups function cleanly without storing plaintext words on disk! (Note: frequency leakage mitigation via coarse TF bucketing or padding can be layered on top.)

## 6. Behavior While Locked vs Unlocked
- **While Unlocked:**
  - Normal capture, chunking, indexing, vector caching, Ask AI, and semantic/BM25 search operate in memory with transparent encrypt-on-write and decrypt-on-read.
- **While Locked:**
  - **Search / Timeline / Collections / Ask AI:** Disabled cleanly behind an inline unlock prompt (`Enter vault passphrase`). Zero plaintext metadata or suggestions exposed (`chrome.omnibox` returns empty `[]` while locked!).
  - **Background Webpage Capture:** Two configurable policies:
    - *Pause capture while locked* (default strictest mode: zero unencrypted capture queue writes).
    - *Public-Key Sealed Queue (Optional):* Encrypt incoming captures cleanly using a cached non-sensitive Vault **X25519/ECDH public key** stored in extension config (`sealedPendingCaptures`), decryptable ONLY upon passphrase unlock (requiring asymmetric sealing, never storing symmetric keys!).

## 7. Non-Destructive Existing Database Migration (`v5 -> v6`)
1. Pre-flight storage check (`storageBudgetMb` & `navigator.storage.estimate()`) requiring `>= 20%` headroom.
2. Transactionally stream existing cleartext rows in bounded batches (`250` docs/batch), encrypt records + HMAC-blind `keywordIndex`, verify round-trip `AES-GCM` tag check per batch, and track resumable `vaultMigrationCursor` in `schemaMeta` so browser shutdown mid-migration recovers cleanly without data loss.
3. Explicitly warn users that encrypted backups **cannot be recovered if passphrase is forgotten** (offer optional printable 24-word recovery key wrapping DEK).

## 8. Encrypted Backup & Restore
- Backup envelope (`format: 'rewind-encrypted-backup'`, `version: 1`):
  - Header: `{ kdf: 'PBKDF2-SHA256', iterations, saltB64, wrappedDekB64, wrapIvB64 }` + single chunked or record-streamed AES-GCM ciphertext (`ciphertextB64`, `ivB64`, `aad: 'rewind-backup-v1'`).
  - Passphrase verification occurs strictly client-side via `unwrapKey`; wrong passphrases fail AES-GCM authentication cleanly without corrupting the active database.

## 9. Password Change & Recovery
- **Passphrase Change:** Unwrap DEK with old KEK -> generate fresh salt -> derive new KEK -> re-wrap identical DEK -> atomic `schemaMeta` swap. Takes `< 500 ms` without touching existing document ciphertexts.
- **Recovery Key (Optional):** Generate random 256-bit recovery key formatted as checksummed base32 phrase; wrap a backup copy of DEK in `schemaMeta.recoveryWrappedDek`.

## 10. Measured & Expected Performance Trade-offs
- Cold Vault Unlock + `VectorIndexCache` load for `10,000` encrypted `384-d` vectors (~`15 MB` ciphertext): ~`30–80 ms` total Web Crypto native AES-GCM hardware-accelerated (`AES-NI` / ARMv8 Crypto) decryption on desktop CPUs.
- Per-page capture overhead: `< 2 ms` per document.
- Key UX tradeoff: zero background search/omnibox suggestions while Vault is locked; forgotten passphrase with disabled recovery key means permanent unrecoverable data loss (zero central server recovery).

## 11. Required Security Testing Before Shipping
- Verify zero plaintext titles, URLs, `keywordIndex` terms, or embeddings remain anywhere in raw IndexedDB LevelDB tables after migration (`strings` inspection test).
- Verify tampered AAD / IV / ciphertext fails Web Crypto authentication tag verification deterministically.
- Verify memory cleanup & `chrome.omnibox` silence immediately after locking Vault.
- Verify interrupted mid-migration browser restart resumes cleanly without half-plaintext/half-ciphertext corruption.

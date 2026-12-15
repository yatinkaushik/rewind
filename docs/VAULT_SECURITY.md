# Rewind Encrypted Memory Vault — Security Architecture (`v0.7.0`)

## Overview

Rewind provides an optional client-side **Encrypted Memory Vault** (Dexie schema `v6`) using Web Crypto primitives so users can protect persisted browsing memories at rest in IndexedDB while retaining full local-first hybrid search when unlocked. Users who do not enable the Vault preserve the existing plaintext local IndexedDB workflow.

## Cryptographic Design

- **Key Derivation Function (KDF):** `PBKDF2-HMAC-SHA256` with **600,000 iterations** (calibrated for modern desktop CPUs) and a fresh 128-bit CSPRNG salt (`crypto.getRandomValues`) derives a 256-bit Key Encryption Key (KEK).
- **Master Secret Wrapping:** A random 256-bit Master Secret is wrapped by the password-derived KEK via **AES-GCM-256** (`unwrapVaultWithPassword`). Password changes (`changePassword`) re-wrap only the Master Secret without requiring full database re-encryption.
- **Recovery Key (Optional):** If selected at setup, the Master Secret is also wrapped by an HKDF key derived from a one-time 256-bit random hex Recovery Key (`XXXX-...`). Rewind **never** persists the plaintext Recovery Key or plaintext password anywhere. No backdoor exists.
- **Domain-Separated Subkeys (`HKDF-SHA256`):**
  - `encKey` (`AES-GCM-256`, `extractable: false`) encrypts record payloads.
  - `idxKey` (`HMAC-SHA-256`, `extractable: false`) computes blinded tokens (`hmacBlindToken`) for exact keyword index & blocked-domain lookups.
- **Authenticated Encryption:** Every encrypted record generates a fresh CSPRNG **96-bit AES-GCM IV** and binds record identity via **Additional Authenticated Data (AAD)**:
  `rewind:v6:<table>:<recordId>`. This defeats cross-record ciphertext swapping and table/ID tampering.

## Protected Data Coverage

When Vault mode is enabled and migrated:
- **Encrypted at rest (`enc` envelope + plaintext columns scrubbed):** `documents` (URL, canonical URL, domain, title, description, full text, language, category, timestamps, contentHash, PDF metadata), `visits`, `chunks`, `embeddings` (model, dimensions, vector format, quantized scale, binary vector bytes), `keywordIndex` (HMAC-blinded `term` + encrypted `{ tf, titleTf, docLength }`), `collections` (name, keywords, centroidVector), `collectionItems`, `graphEdges`, `documentVersions`, `blockedDomains` (HMAC-blinded key `enc_<24hex>` + encrypted domain/reason), `conversations`, `messages` (content, mode, citations), and sensitive `settings` fields (`perSiteDisabledDomains`, `geminiApiKey`).

## Key Lifecycle, Concurrency & Lock Behavior (`v0.7.0` Hardened)

- Unlocked `CryptoKey` handles (`encKey`, `idxKey`) exist **exclusively in volatile background service worker RAM** (`VaultManager`).
- Neither keys nor plaintext passwords are ever persisted to `chrome.storage.local`, `chrome.storage.session`, `localStorage`, caches, exports, or logs.
- **Lifecycle Serialization & Epoch Guards (`VSR-001`–`VSR-004`):**
  - All vault header/migration lifecycle calls (`enableVaultWithMigration`, `unlock`, `changePassword`, `recoverWithKeyAndResetPassword`, `disableVaultAndDecrypt`) serialize through `withLifecycleLock` to prevent cross-view race conditions.
  - Monotonic `lockEpoch` checks abort in-flight searches, Ask AI synthesis (`AbortController` bound to `onLock`), queue embeddings, PDF ingestion, and backup restores if the Vault locks mid-operation.
  - Zustand `vaultEpoch` rejects any late IPC payloads arriving after `VAULT_STATUS_BROADCAST` locks the UI.
- **Automatic Lock:** Triggers on MV3 service worker termination/suspension, browser restart, inactivity timeout (`vaultAutoLockMinutes`, default `15` min), or explicit manual Lock.
- **Lock Consequences (Fail-Closed):**
  - `VectorIndexCache`, `KeywordPostingCache`, and in-memory Zustand UI state are immediately wiped; `chrome.storage.session` Gemini API key is cleared.
  - Web capture (`CAPTURE_PAGE`) pauses (`skipped: true, reason: 'vault_locked'`) rather than queuing plaintext.
  - Non-theme settings mutations (`vaultAutoLockMinutes`, `retentionDays`, `embeddingModel`, privacy lists, API keys) are rejected while locked (`VSR-005`).

## Threat Model Distinctions

| Threat | Mitigation Status | Notes |
|---|---|---|
| **Offline theft of extension profile / IndexedDB on disk** | **Protected (authenticated)** | Stored text, URLs, titles, chats, API keys, and vectors are AES-GCM-256 ciphertext; attacker only sees record counts, schema state, timestamps=0 stubs, and SHA-256 doc IDs (`doc_<hex>`). |
| **Access while Vault is locked** | **Protected (fail-closed)** | UI renders only lock screen; background worker rejects all read/capture/omnibox/queue requests and aborts in-flight async operations. |
| **Other unprivileged browser tabs / malicious webpages** | **Protected** | Content scripts can only send `CAPTURE_PAGE` and `GET_RECORDING_STATE`; all vault, backup, and read RPCs reject non-extension origins. |
| **Tampered ciphertext, auth tags, or swapped records** | **Protected** | Detected immediately by AES-GCM-256 authentication tag + per-record AAD. |
| **Tampered `.rwvault` encrypted backups & KDF DoS** | **Protected** | Full envelope header authenticated as AES-GCM AAD; KDF iterations bounded (`10,000`–`1,000,000`), full-array & depth-16 prototype validation (`VSR-006`). |
| **Compromised host OS / active RAM inspection while unlocked** | **Not mitigated** | Any process with OS debug permissions can read Chromium process memory while keys are unlocked in RAM; JavaScript cannot guarantee deterministic zeroization of GC'd buffers or `CryptoKey` internals. |
| **Malicious browser extension with filesystem/debugger privileges or browser compromise** | **Not mitigated** | Browser/OS security boundary is the root of trust while unlocked. |

> **Honest verification statement:** The Vault cryptography, concurrency guards, migration recovery, and canary sweeps are verified by automated internal review and security tests (`tests/security/vault.test.ts` and `tests/security/vault-adversarial.test.ts` — see [docs/VAULT_SECURITY_REVIEW.md](VAULT_SECURITY_REVIEW.md)), **not** an external third-party cryptographic audit or formal proof.

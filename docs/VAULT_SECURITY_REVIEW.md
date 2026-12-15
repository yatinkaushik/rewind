# Rewind Encrypted Vault — Source-Level Adversarial Security Review (v0.7.0)

> **Scope & Disclaimer:** This document records a structured **internal self-review** performed by the project maintainer during Session 6 (`v0.7.0-rc`). It is **not** an independent third-party cryptographic or penetration audit. Rewind's Vault protects local persisted browsing memories at rest against offline disk/profile inspection and locks active UI/API access, **not** against a compromised browser process, malicious browser extension with host/debugger access, or OS-level RAM inspection while the vault is unlocked.

---

## Executive Summary

Source inspection across the background service worker (`src/entrypoints/background.ts`), `VaultManager` (`src/db/vault-manager.ts`), cryptography helpers (`src/crypto/vault-crypto.ts`), backup importers (`src/db/backup.ts`, `src/db/encrypted-backup.ts`), indexing queue (`src/db/queue.ts`), repository (`src/db/repository.ts`), and Zustand UI store (`src/state/useRewindStore.ts`) identified **7 concrete concurrency, validation, and lifecycle findings** (`VSR-001` through `VSR-007`) plus **4 explicit residual metadata/architectural disclosures** (`VSR-R1` through `VSR-R4`).

All 7 code-level findings (`VSR-001` through `VSR-007`) were resolved in `src/` and covered by deterministic regression tests in [`tests/security/vault-adversarial.test.ts`](../../tests/security/vault-adversarial.test.ts) (8 new adversarial suites covering all 12 specified attack scenarios + cross-table canary leakage sweep).

---

## Findings & Resolutions

### VSR-001 — Lock-Race Plaintext Leakage & Generation Continuation Across Async Operations
- **Severity:** Medium
- **Affected Components:** `src/db/vault-manager.ts`, `src/entrypoints/background.ts`, `src/db/queue.ts`, `src/db/backup.ts`
- **Reproduction Steps:**
  1. Trigger `SEARCH_MEMORIES`, `ASK_AI` (cloud Gemini or local generation), `EXPORT_DATA`, `EXPORT_ENCRYPTED_BACKUP`, `INDEX_PDF_DOCUMENT`, or `RESTORE_ENCRYPTED_BACKUP` while the vault is unlocked.
  2. Call `LOCK_VAULT` (or hit the inactivity timer) while `embedQuery`, network inference, or multi-step serialization is awaiting completion.
  3. Previously, completed `SEARCH_MEMORIES` or `EXPORT_DATA` calls could still return decrypted payloads via `sendResponse`, `ASK_AI` network generation continued until `saveConversationTurn` failed, and indexing queue jobs only failed inside `saveChunkEmbeddings`.
- **Root Cause:** `VaultManager` lacked a monotonic session/lock epoch token checked after `await` boundaries and had no abort hook wired into active `ASK_AI` generation.
- **Resolution:**
  - Added monotonic `lockEpoch` to `VaultManager` (incremented on every `lock()`, `unlock()`, `recoverWithKeyAndResetPassword()`, `changePassword()`, migration completion, and disablement) with `getLockEpoch()` and `assertUnlockedEpoch(expectedEpoch)`.
  - Enforced `assertUnlockedEpoch(startEpoch)` before returning decrypted responses across `SEARCH_MEMORIES`, `ASK_AI`, `EXPORT_DATA`, `EXPORT_ENCRYPTED_BACKUP`, `RESTORE_ENCRYPTED_BACKUP`, `INDEX_PDF_DOCUMENT`, `SYNC_AUTO_COLLECTIONS`, `GET_SESSIONS`, `GET_TIMELINE`, `GET_RELATED_MEMORIES`, and `GET_DOCUMENT_VERSIONS`.
  - Wired an `AbortController` bound to `repo.vault.onLock()` directly into `generateGeminiGroundedAnswer` and `generateLocalLlmGroundedAnswer` so locking aborts ongoing inference.
  - Added `assertUnlockedEpoch(startEpoch)` after `embedHandler` in `DurableIndexingQueue.runSingleJob` and inside every document loop iteration of `restorePortableBackup`.
- **Regression Test:** `tests/security/vault-adversarial.test.ts` ("Scenario 1 & 2", "Scenario 3 & 11", "Scenario 7").
- **Residual Risk:** If a third-party network request (Gemini opt-in) had already transmitted its HTTP request body before lock occurred, TLS egress cannot be recalled once on the wire.

---

### VSR-002 — Stale Runtime IPC Response Repopulating Cleared UI State After Lock
- **Severity:** Medium
- **Affected Component:** `src/state/useRewindStore.ts`
- **Reproduction Steps:**
  1. Trigger a search, timeline load, collection load, session reconstruction, or Ask AI request in the side panel.
  2. Lock the vault via another tab, popup shortcut, or inactivity alarm (`VAULT_STATUS_BROADCAST` wipes UI state).
  3. An in-flight IPC promise initiated *before* lock resolves *after* the wipe, writing decrypted titles/snippets back into Zustand state.
- **Root Cause:** `VAULT_STATUS_BROADCAST` cleared Zustand arrays (`searchResults`, `messages`, `timelineDocs`, `collections`, `sessions`), but individual async actions did not track vault transitions across their `await` boundary.
- **Resolution:** Added `vaultEpoch` and `isVaultLockedState()` checks inside `useRewindStore`. Every `VAULT_STATUS_BROADCAST` increments `vaultEpoch` and resets loading flags; all async state writers (`bootstrap`, `runSearch`, `loadTimeline`, `askAi`, `selectConversation`, `loadCollections`, `selectCollection`, `syncAutoCollections`, `loadSessions`) discard responses if `vaultEpoch` changed or the vault is locked/migrating.
- **Regression Test:** `tests/security/vault-adversarial.test.ts` ("Scenario 4").
- **Residual Risk:** React state cleared in memory cannot force immediate V8 garbage collection; old string objects may persist in the browser renderer heap until GC runs (standard JS/DOM limitation).

---

### VSR-003 — Unserialized Concurrent Vault Lifecycle Operations Across Extension Views
- **Severity:** Medium
- **Affected Component:** `src/db/vault-manager.ts`
- **Reproduction Steps:** Open two extension contexts (e.g., side panel and settings page) and concurrently dispatch `ENABLE_VAULT`, `CHANGE_VAULT_PASSWORD`, `DISABLE_VAULT`, or `RECOVER_VAULT_WITH_KEY`.
- **Root Cause:** Lifecycle methods operated directly on `this.cachedState`, `this.keys`, and `schemaMeta` without mutual exclusion, permitting overlapping migration loops or header updates.
- **Resolution:** Added an internal Promise queue (`withLifecycleLock`) serializing all vault header/state transitions (`enableVaultWithMigration`, `resumeEncryptMigration`, `unlock`, `recoverWithKeyAndResetPassword`, `changePassword`, `disableVaultAndDecrypt`, `resumeDecryptMigration`).
- **Regression Test:** `tests/security/vault-adversarial.test.ts` ("Scenario 5 & 8").
- **Residual Risk:** None for extension SW concurrency (SW handles indexed writes through a single JS isolate).

---

### VSR-004 — Interrupted Migration Leaves Key References Resident & Unchecked Settings Plaintext
- **Severity:** High (Data/Key Hygiene)
- **Affected Component:** `src/db/vault-manager.ts`
- **Reproduction Steps:**
  1. Interrupt `runEncryptMigrationLoop` or `runDecryptMigrationLoop` via simulated failure or test batch stop (`maxBatchesBeforeAbortForTest`).
  2. Previously, `catch`/early-exit restored `this.cachedState = 'migrating_encrypt'` while retaining non-null `this.keys` in memory, and `inspectUnencryptedRecordsCount()` omitted `db.settings` (`geminiApiKey` / `perSiteDisabledDomains`).
  3. Additionally, `runDecryptMigrationLoop` loaded all encrypted documents into an array via `.toArray()` instead of linear `primaryKeys()`.
- **Root Cause:** Incomplete cleanup in early-exit/`catch` blocks and missing `settings` check in final migration verification.
- **Resolution:**
  - Cleared `this.keys = null` whenever `enableVaultWithMigration`/`runEncryptMigrationLoop`/`runDecryptMigrationLoop` exits in any non-`unlocked` state (`migrating_encrypt` / `migrating_decrypt`), and checked `if (!this.keys) throw new VaultLockedError(...)` inside both `migrateLinear` and `decryptLinear` batch loops.
  - Updated `inspectUnencryptedRecordsCount()` to verify `db.settings` carries an `enc` envelope with cleared plaintext `geminiApiKey` and `perSiteDisabledDomains`.
  - Converted `runDecryptMigrationLoop` documents step from `.toArray()` to bounded `O(N)` `primaryKeys()` batches (`BATCH = 400`).
- **Regression Test:** `tests/security/vault-adversarial.test.ts` ("Scenario 6", "Scenario 10 & 12").
- **Residual Risk:** JavaScript `CryptoKey` objects held in `this.keys` cannot be byte-zeroed deterministically; setting `this.keys = null` releases references for GC cleanly.

---

### VSR-005 — Locked Settings Mutation & Missing Broadcast on Factory Reset
- **Severity:** Medium
- **Affected Components:** `src/db/repository.ts`, `src/entrypoints/background.ts`
- **Reproduction Steps:** While vault is locked, send `UPDATE_SETTINGS` with `{ vaultAutoLockMinutes: 0 }` or `{ retentionDays: 1 }`. Previously only 4 fields (`perSiteDisabledDomains`, `geminiApiKey`, `recordingEnabled`, `cloudAiEnabled`) checked `vault.assertReadable()`.
- **Root Cause:** Allowlist omission in `updateSettings`. In addition, `CLEAR_ALL_DATA` with `resetSettings: true` reset `schemaMeta` without sending `VAULT_STATUS_BROADCAST` to open extension views.
- **Resolution:**
  - Tightened `RewindRepository.updateSettings()` to allow only `theme` updates while locked/migrating; all other setting keys enforce `this.vault.assertReadable()`.
  - Added `broadcastVaultStatus()` inside `CLEAR_ALL_DATA` when `req.resetSettings` resets Vault configuration.
- **Regression Test:** `tests/security/vault-adversarial.test.ts` ("Scenario 8 & 9", "Scenario 10 & 12").
- **Residual Risk:** Theme preference (`light`/`dark`/`system`) remains readable and toggleable on the lock screen by design.

---

### VSR-006 — Backup Prototype-Pollution Bypass Past Array Index 50 & High KDF Iteration Cap
- **Severity:** Low / Medium
- **Affected Components:** `src/db/backup.ts`, `src/db/encrypted-backup.ts`
- **Reproduction Steps:**
  1. Supply a `.rwbackup` JSON payload containing `{"__proto__": {"polluted": true}}` at array index `60` (`> 50`) or nested `> 8` levels deep (`hasUnsafeProtoKeys` stopped scanning arrays after 50 entries and returned `false` above depth `8`).
  2. Supply a `.rwvault` file claiming `iterations: 1_999_999` (`MAX_ACCEPTED_ITERATIONS = 2_000_000`) to force slow PBKDF2 execution before authentication fails.
- **Root Cause:** Overly aggressive scan early-exit in `hasUnsafeProtoKeys` and generous upper bound in `encrypted-backup.ts`. Also `parseAndPreviewBackup` did not explicitly strip any attacker-supplied `enc` field inside `payload.settings`.
- **Resolution:**
  - Updated `hasUnsafeProtoKeys()` to reject any object nested deeper than 16 levels and walk all array items (up to `200_000`).
  - Lowered `MAX_ACCEPTED_ITERATIONS` in `src/db/encrypted-backup.ts` to `1_000_000` (maintaining headroom above calibrated `600_000`).
  - Stripped any imported `enc` field from `restSettings` during `parseAndPreviewBackup()`.
- **Regression Test:** `tests/security/vault-adversarial.test.ts` ("Scenario 8 & 9").
- **Residual Risk:** Crafted valid `1_000_000`-iteration encrypted backups still trigger ~0.5–1.5 s of single-call Web Crypto PBKDF2 CPU work when intentionally imported by the user.

---

### VSR-007 — Missing Canary / Recovery Key Leak Audit Verification Across Secondary Tables
- **Severity:** Informational / Verified Clean After Audit
- **Affected Components:** `src/db/vault-manager.ts`, `src/db/repository.ts` (`deleteDocumentCascade`, `documentVersions`, `graphEdges`, `collections`, `blockedDomains`)
- **Verification:** Inspected raw IndexedDB rows across all 15 Dexie tables (`documents`, `visits`, `chunks`, `embeddings`, `keywordIndex`, `collections`, `collectionItems`, `graphEdges`, `documentVersions`, `blockedDomains`, `conversations`, `messages`, `settings`, `schemaMeta`) after Vault migration and lock, confirming `0` canary substrings (`CANARY_SECRET_*`, URLs, PDF secrets, conversation prompts/citations, API keys, disabled/blocked domains) appear in raw storage and that `recoveryKey` never appears in `VaultStatusPayload` or backups.
- **Note on Recovery Key Rotation:** By design in v0.6/v0.7, using the 256-bit recovery key resets the password wrapper while keeping the recovery wrap intact unless Vault is disabled and re-enabled. Because the current Lock view has no post-reset recovery key re-display modal, automatic invalidation without user capture could silently lock out a user who relies on a printed copy. Documented cleanly in `VAULT_LIMITATIONS.md`.

---

## Explicit Residual Risks & Observable Metadata (Honest Disclosure)

Even with Vault encryption enabled and verified cleanly at rest, the following structural metadata remains observable to an attacker with offline disk read access to Chrome/Edge/Brave's IndexedDB backing SQLite/LevelDB files:

1. **Deterministic Document Identifiers (`VSR-R1`):** `document.id` is `doc_${sha256(normalizedUrl).slice(0, 24)}`. Plaintext URLs are encrypted inside `enc`, **however** an attacker who guesses a specific candidate URL can hash it (`SHA-256`) and check whether that exact `doc_` ID exists in `documents`, `chunks`, `visits`, `collectionItems`, `documentVersions`, or `graphEdges`. Fixing this requires breaking deterministic URL lookup keys across unvaulted/vaulted modes (salted HMAC primary-key re-keying), tracked as a v0.8 enhancement.
2. **Record Counts, Chunk Counts & Ciphertext Sizes (`VSR-R2`):** IndexedDB table cardinality (`documents.count()`, `visits.count()`, `conversations.count()`, `chunkCount`, `embeddedChunkCount`, `indexingStatus`, `indexingJobs` queue state) and AES-GCM ciphertext lengths correlate with browsing volume and page lengths.
3. **HMAC-Blinded Search Term Equality & Frequency (`VSR-R3`):** `keywordIndex.term` uses a domain-separated keyed HMAC-SHA256 digest (`idxKey`), preventing dictionary reversal without the master key, but leaks whether two documents share an identical normalized term (frequency/equality leakage across encrypted records).
4. **Browser/OS Storage & Erasure Limits (`VSR-R4`):** WebExtensions cannot control LevelDB/SQLite WAL compaction, browser crash dumps, SSD wear-leveling, OS swap/hibernation files, or runtime JS heap zeroization while unlocked. Deleting a memory or running factory reset clears active logical Dexie records and in-memory caches, **not** physical storage blocks (`VAULT_LIMITATIONS.md`).

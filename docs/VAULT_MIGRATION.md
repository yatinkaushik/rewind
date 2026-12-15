# Rewind Vault Migration & Crash Recovery (`v5 -> v6`)

## Schema Evolution (`CURRENT_SCHEMA_VERSION = 6`)

- Dexie schema `v6` preserves all existing stores and indexes non-destructively while adding optional `enc?: EncryptedEnvelope` support across all memory tables and `vaultAutoLockMinutes` on `settings`.
- Unconfigured users continue running on schema `v6` with zero encryption overhead or mandatory setup.

## Enabling Vault (`enableVaultWithMigration`)

1. **Storage Quota Check:** Checks `navigator.storage.estimate()` to confirm sufficient headroom before starting migration.
2. **Header Initialization:** Generates a CSPRNG Master Secret, wraps it with PBKDF2-SHA256 (`600,000` iterations) + optional Recovery Key, and atomically records `vault_header`, `vault_state = 'migrating_encrypt'`, and `vault_migration_journal` inside `schemaMeta`.
3. **Batched Encrypt + Pre-Wipe Round-Trip Verification:**
   - Encrypts records in batches (`documents`, `visits`, `chunks`, `embeddings`, `keywordIndex`, `collections`, `collectionItems`, `graphEdges`, `documentVersions`, `conversations`, `messages`, `blockedDomains`, `settings`).
   - For `documents`, verifies round-trip decryption in memory before committing ciphertext + scrubbed stubs over plaintext rows.
   - Updates `vault_migration_journal` progress after each committed document batch.
4. **Atomic Commit:** Sets `vault_state = 'enabled'` only after all tables finish migrating cleanly.

## Interrupted Crash Recovery (`resumeEncryptMigration`)

- If the browser closes, crashes, or the MV3 service worker suspends mid-migration, `vault_state` stays `'migrating_encrypt'` in `schemaMeta`.
- Capture, background indexing, and search remain paused (`isLockedOrMigrating() === true`).
- On next launch, the Side Panel renders the **Resume Vault Encryption** prompt; entering the vault password unwraps the Master Secret (rejecting incorrect passwords safely without mutating records) and resumes encrypting only remaining unencrypted rows (`!row.enc`).
- Already-encrypted rows are skipped idempotently, preventing double-encryption or record loss.

## Disabling Vault (`disableVaultAndDecrypt`)

- Requires the current Vault password and explicit confirmation in **Settings -> Encrypted Memory Vault -> Disable Vault Encryption**.
- Decrypts all records in batches, restores plaintext primary keys (`keywordIndex`, `blockedDomains`), removes vault metadata from `schemaMeta`, and resets Vault state to `'unconfigured'`.

## Important Forensic & Browser Storage Note

Clearing or overwriting IndexedDB rows logically removes plaintext from active database records and application caches. However, browser SQLite/LevelDB compaction internals, OS pagefiles, SSD wear-leveling blocks, and prior unencrypted `.json` exports mean browser extensions **cannot guarantee forensic-grade physical erasure** of previously written plaintext on disk.

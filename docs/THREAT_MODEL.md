# Rewind Threat Model (`v0.7.0`)

## Scope & Assets
- **Sensitive Assets:** User browsing history, extracted webpage text, PDF text, INT8 vector embeddings, HMAC-blinded keyword index, page version snapshots, knowledge graph edges, smart collections, Ask AI conversation history, optional user-supplied Gemini API key, and encrypted vault master keys.
- **Trust Boundaries:**
  1. Untrusted webpages `<->` Isolated Content Script
  2. Content Script `<->` Background Service Worker (`chrome.runtime.onMessage`)
  3. Background Service Worker `<->` Offscreen Inference Document
  4. Extension UI (`sidepanel`, `onboarding`, `options`) `<->` Background Service Worker
  5. Retrieved Webpage Text `<->` Extractive QA / Chrome `LanguageModel` / Optional Gemini Cloud Prompt
  6. Extension Storage (`chrome.storage.session` / IndexedDB) `<->` Local OS User Profile / Offline Disk

## Protection Matrix (Honest Security Claims)

| Threat | Protected When Vault Enabled? | Mechanism & Notes |
| :--- | :--- | :--- |
| **Offline disk / profile theft while locked** | **Yes (payloads encrypted)** | Sensitive fields across all 14 user tables encrypted with **AES-GCM-256** (`encKey`) and **PBKDF2-SHA256 (`600,000` iterations)** wrapped master key + optional 256-bit recovery key. |
| **Unauthorized access while locked** | **Yes (fail-closed)** | Volatile RAM keys wiped on lock/restart/timeout/SW unload; `lockEpoch` + UI `vaultEpoch` abort in-flight searches, Ask AI generation, indexing, and stale UI renders. Background capture skips persistence cleanly. |
| **Malicious webpages / DOM XSS / CORS scripts** | **Yes (web-extension origin)** | No `<all_urls>` resources; React escapes all strings without `dangerouslySetInnerHTML`; `isSafeHttpUrl()` blocks `javascript:`/`data:` links; strict MV3 CSP (`'self' 'wasm-unsafe-eval'`). |
| **Spoofed content-script privilege escalation** | **Yes** | `isAuthorizedSenderForRequest()` limits webpage content scripts to `CAPTURE_PAGE` and `GET_RECORDING_STATE`; validates runtime ID, size bounds, and prototype keys. |
| **Deleted-memory leakage in UI / citations / graph** | **Yes** | `deleteDocumentCascade()` atomically scrubs visits, chunks, INT8 embeddings, keyword rows, indexing jobs, graph edges, versions, collection links, and affected chat message excerpts/citations. |
| **Other local OS processes / RAM inspection while unlocked** | **No** | While unlocked, decrypted keys, `VectorIndexCache` (`Int8Array`), and active JS strings live in Chromium process memory. Any process with debugger/OS admin privilege can inspect process RAM. |
| **Compromised browser / malicious privileged extensions** | **No** | A compromised browser runtime or malicious extension with debugger/native messaging access can intercept extension IPC or DOM state. |
| **Physical forensic flash / WAL recovery** | **No guarantee** | Logical Dexie deletion/reset cannot command browser SQLite/LevelDB WAL compaction or SSD wear-leveling physical erasure (`VAULT_LIMITATIONS.md`). |

## Mitigated Threats Table

| Threat | Mitigation | Verification |
| :--- | :--- | :--- |
| **Cross-context privilege escalation** | `isAuthorizedSenderForRequest()` + `validateRuntimeRequest()` (`Object.hasOwn` prototype guards, strict bounds). | `tests/security/security.test.ts`, `tests/security/vault.test.ts` |
| **Lock-race & stale UI response leakage** | Monotonic `VaultManager.lockEpoch`, `VaultManager.withLifecycleLock`, lock-aborted `Ask AI` controller, and Zustand `vaultEpoch` response gating (`VSR-001`..`VSR-005`). | `tests/security/vault-adversarial.test.ts` |
| **Malicious HTML / XSS / unsafe navigation** | Readability + structured fallback strip active tags/hidden DOM/inputs; safe React rendering; URL scheme whitelist. | `tests/security/security.test.ts` |
| **Untrusted backups & KDF exhaustion DoS** | `.rwbackup` enforces 50 MB / count caps, full-array & depth-16 prototype validation, stripped `enc`; `.rwvault` validates PBKDF2 `<= 1,000,000` and AES-GCM-256 + AAD authentication before DB writes. | `tests/security/vault-adversarial.test.ts`, `tests/integration/backup.test.ts` |
| **Prompt injection in retrieved pages** | `sanitizeUntrustedContextText()` strips control chars/override strings; system instructions isolate excerpts as untrusted data; generated answers cannot trigger privileged actions. | `tests/unit/local-llm.test.ts`, `tests/security/security.test.ts` |
| **API key exposure** | Gemini keys default to volatile `chrome.storage.session`; optional persistent keys are encrypted inside Vault `settings.enc` when enabled and scrubbed from backups/exports/errors/logs. | `tests/security/vault-adversarial.test.ts`, `tests/security/security.test.ts` |
| **CSP / remote executable code** | Locally bundled ONNX WASM/MJS (`onnx/`) and PDF.js worker (`pdf/pdf.worker.min.mjs`), `useWasmCache = false`. | `wxt.config.ts`, `tests/e2e/real-inference.spec.ts` |

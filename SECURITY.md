# Security Policy

## Reporting a Vulnerability
If you discover a security or privacy vulnerability in Rewind (for example, a bypass of sensitive-site exclusions, XSS in extension UI, runtime message validation issue, vault cryptographic/lifecycle flaw, or credential leakage), please open a private security advisory on GitHub or contact the repository maintainers before disclosing publicly.

## Security Architecture Summary
- **Zero-Backend Local-First Storage:** Browsing data, chunks, INT8 embeddings, graph edges, page versions, and chat logs stay in local browser IndexedDB.
- **Optional Encrypted Memory Vault (`v0.6.0+`, hardened `v0.7.0`):**
  - When enabled, sensitive fields across all user data tables (including persisted API keys, domain lists, search indexes, and conversation history) are encrypted at rest with **AES-GCM-256** using non-extractable keys derived via **HKDF-SHA256** from a 256-bit random master key, wrapped with **PBKDF2-SHA256 (`600,000` iterations)**.
  - Decrypted keys reside strictly in volatile memory, clear automatically on lock/restart/inactivity/SW unload, and guard async searches, Ask AI generation, backups, and indexing queues with monotonic `lockEpoch` checks.
  - See [docs/VAULT_SECURITY.md](docs/VAULT_SECURITY.md), [docs/VAULT_LIMITATIONS.md](docs/VAULT_LIMITATIONS.md), and [docs/VAULT_SECURITY_REVIEW.md](docs/VAULT_SECURITY_REVIEW.md).
- **Strict MV3 CSP:** `script-src 'self' 'wasm-unsafe-eval'; object-src 'self'`. No remote executable scripts, no `eval()`, no `blob:` worker scripts (`env.useWasmCache = false`).
- **Validated Cross-Context Messaging:** All runtime messages are validated via `validateRuntimeRequest()` and `isAuthorizedSenderForRequest()` with payload size bounds and prototype-pollution guards (`Object.hasOwn`).
- **Prompt Injection Defense:** Retrieved webpage text is treated strictly as untrusted data and sanitized via `sanitizeUntrustedContextText()` before inclusion in extractive answers, local prompts, or optional cloud prompts.
- **Explicit Consent & Sensitive Exclusions:** Recording is disabled until onboarding consent is granted; incognito windows, password fields, auth/checkout flows, hidden DOM/inputs, and banking/webmail/messaging domains are excluded automatically.
- **Optional Cloud AI Key Handling:** User-supplied Gemini API keys default to volatile `chrome.storage.session`, are transmitted only via `x-goog-api-key` header when Cloud mode is explicitly enabled, and are excluded from all exports, backups, errors, and logs.

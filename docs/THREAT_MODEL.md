# Rewind Threat Model

## Scope & Assets
- **Sensitive Assets:** User browsing history, extracted webpage text, local search index, optional user-supplied Gemini API key.
- **Trust Boundaries:**
  1. Untrusted webpages <-> Isolated Content Script
  2. Content Script <-> Background Service Worker (`chrome.runtime.onMessage`)
  3. Retrieved Webpage Text <-> Extractive QA / Optional Gemini Cloud Prompt
  4. Extension Storage (IndexedDB) <-> Local OS User Profile

## Mitigated Threats

| Threat | Mitigation | Verification |
| :--- | :--- | :--- |
| **Malicious HTML / XSS in captured pages** | Readability + DOM cloning strips `<script>`, `<iframe>`, `<svg>`, event handlers; React renders plain text without `dangerouslySetInnerHTML`. | `tests/security/security.test.ts` |
| **Prompt injection in retrieved pages** | `sanitizeUntrustedContextText()` neutralizes control chars and instruction overrides; system prompt marks excerpts as untrusted JSON data. | `tests/unit/search.test.ts`, `tests/security/security.test.ts` |
| **Message spoofing / prototype pollution** | `validateRuntimeRequest()` enforces allowlisted message types, strict length caps, and `Object.hasOwn` checks for `__proto__`, `constructor`, `prototype`, `id`. | `tests/unit/search.test.ts`, `tests/security/security.test.ts` |
| **Credential / token leakage via URLs** | `sanitizeAndNormalizeUrl()` strips `user:pass@`, `#fragments`, and auth/token/session query params (`token`, `code`, `jwt`, `api_key`, etc.). | `tests/unit/privacy.test.ts` |
| **Accidental capture of auth / checkout / private chat** | Content script skips DOMs with password/card fields; background re-evaluates domain/path/title rules and `sender.tab.incognito`. | `tests/unit/privacy.test.ts`, `tests/e2e/extension.spec.ts` |
| **Storage exhaustion / oversized documents** | Capture text capped at 80,000 chars (`isTruncated` recorded); queue enforces backpressure (`maxQueueDepth`); retention & budget eviction runs periodically. | `tests/unit/capture.test.ts`, `tests/integration/db-and-search.test.ts` |
| **API key exposure in exports or URLs** | `exportDataSafe()` omits `geminiApiKey`; Gemini adapter sends key in `x-goog-api-key` header rather than URL query string. | `tests/integration/db-and-search.test.ts`, `tests/security/security.test.ts` |
| **CSP / remote code execution in MV3** | Strict MV3 CSP (`script-src 'self' 'wasm-unsafe-eval'`), ONNX WASM/MJS assets bundled locally in `onnx/`, `useWasmCache = false`. | `wxt.config.ts`, `src/ai/embeddings.ts` |

## Known Residual Risks
- **Local storage encryption at rest:** IndexedDB in Chromium is stored unencrypted inside the OS user profile directory unless OS full-disk encryption (BitLocker / FileVault / LUKS) is enabled.
- **Heuristic exclusions:** Unlisted custom internal auth portals without `password` inputs or standard URL paths may require adding the domain to the user blocklist.

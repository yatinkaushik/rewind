# Rewind Threat Model

## Scope & Assets
- **Sensitive Assets:** User browsing history, extracted webpage text, local search index, optional user-supplied Gemini API key.
- **Trust Boundaries:**
  1. Untrusted webpages <-> Isolated Content Script
  2. Content Script <-> Background Service Worker (`chrome.runtime.onMessage`)
  3. Background Service Worker <-> Offscreen Document
  4. Extension UI (`sidepanel`, `onboarding`, `options`) <-> Background Service Worker
  5. Retrieved Webpage Text <-> Extractive QA / Optional Gemini Cloud Prompt
  6. Extension Storage (`chrome.storage.session` / IndexedDB) <-> Local OS User Profile

## Mitigated Threats

| Threat | Mitigation | Verification |
| :--- | :--- | :--- |
| **Cross-context privilege escalation** | `isAuthorizedSenderForRequest()` verifies `sender.id === runtimeId` and restricts webpage content scripts (`sender.url` non-extension) strictly to `CAPTURE_PAGE` and `GET_RECORDING_STATE`, while extension pages (`chrome-extension://<id>/...`, including tabs) use privileged endpoints. | `tests/security/security.test.ts`, `tests/e2e/extension.spec.ts` |
| **Extension resource fingerprinting** | Removed `<all_urls>` `web_accessible_resources`; ONNX assets load strictly same-origin within the offscreen document. | `wxt.config.ts` |
| **Malicious HTML / XSS / unsafe navigation** | Readability + fallback strip `<script>`, `<iframe>`, `<svg>`, event handlers; React renders plain text without `dangerouslySetInnerHTML`; `isSafeHttpUrl()` blocks `javascript:`, `data:`, and `file:` links in UI click handlers. | `tests/security/security.test.ts` |
| **Deleted memory persistence in chat citations** | `deleteDocumentCascade()` atomically removes associated visits, chunks, embeddings, keyword postings, indexing jobs, collection links, and both `citations[]` and response body text excerpts in `messages`. | `tests/integration/db-and-search.test.ts`, `tests/integration/collections.test.ts` |
| **Hidden DOM & user-entered text capture** | Strip `form`, `input`, `textarea`, `select`, `[contenteditable]`, `[role="textbox"]`, `[hidden]`, `[aria-hidden="true"]`, inline AND computed stylesheet `display:none`/`visibility:hidden`, and `.sr-only` before extraction. | `tests/security/security.test.ts` |
| **Untrusted JSON backups & malicious PDFs** | `parseAndPreviewBackup()` enforces 50 MB / record caps, rejects prototype-polluting keys (`__proto__`/`constructor`/`prototype`), and strips unsafe URLs; `extractPdfFromBytes()` disables XFA/system fonts, strips control chars, and restricts public URL fetches to `credentials: 'omit'`. | `tests/integration/backup.test.ts`, `tests/unit/pdf.test.ts` |
| **Prompt injection in retrieved pages** | `sanitizeUntrustedContextText()` neutralizes control chars and instruction overrides; system prompt isolates excerpts as untrusted JSON data; extractive & cloud responses cannot invoke privileged actions. | `tests/unit/search.test.ts`, `tests/security/security.test.ts` |
| **Message spoofing / prototype pollution** | `validateRuntimeRequest()` enforces allowlisted message types, strict length caps, and `Object.hasOwn()` checks for `__proto__`, `constructor`, `prototype`, and `id`. | `tests/unit/search.test.ts`, `tests/security/security.test.ts` |
| **Credential / token leakage via URLs** | `sanitizeAndNormalizeUrl()` strips `user:pass@`, `#fragments`, and auth/token/session query params. | `tests/unit/privacy.test.ts` |
| **API key exposure in storage, exports, or errors** | Gemini API keys default to `chrome.storage.session` (cleared on browser close), are stripped from `GET_SETTINGS`, `exportDataSafe()`, and error bodies (`AIza...` redacted), and sent only via `x-goog-api-key` header. | `tests/integration/db-and-search.test.ts`, `tests/security/security.test.ts` |
| **CSP / remote code execution in MV3** | Strict MV3 CSP (`script-src 'self' 'wasm-unsafe-eval'`), ONNX WASM/MJS (`onnx/`) and PDF.js worker (`pdf/pdf.worker.min.mjs`) bundled locally, `useWasmCache = false`. | `wxt.config.ts`, `src/ai/embeddings.ts`, `src/capture/pdf-extractor.ts` |

## Known Residual Risks
- **Optional persistent key storage:** If a user explicitly opts in to *"Remember API key across browser restarts"*, the key is stored unencrypted in local IndexedDB (protected only by OS user-profile isolation and OS disk encryption).
- **Heuristic exclusions:** Unlisted custom internal portals without password fields or standard auth paths may require manual domain blocking in Settings.
- **Prompt injection:** While sanitization reduces prompt-injection risks, no sanitizer guarantees complete immunity against novel adversarial phrasing in cloud LLM prompts.

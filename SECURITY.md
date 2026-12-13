# Security Policy

## Reporting a Vulnerability
If you discover a security or privacy vulnerability in Rewind (for example, a bypass of sensitive-site exclusions, XSS in extension UI, runtime message validation issue, or credential leakage), please open a private security advisory on GitHub or contact the repository maintainers before disclosing publicly.

## Security Architecture Summary
- **Zero-Backend Local-First Storage:** Browsing data, chunks, embeddings, and chat logs stay in local browser IndexedDB.
- **Strict MV3 CSP:** `script-src 'self' 'wasm-unsafe-eval'; object-src 'self'`. No remote scripts, no `eval()`, no `blob:` factory wrapping (`env.useWasmCache = false`).
- **Validated Cross-Context Messaging:** All runtime messages are validated at runtime via `validateRuntimeRequest()` against strict type allowlists, payload size bounds, and prototype-pollution guards (`Object.hasOwn`).
- **Prompt Injection Defense:** Retrieved webpage text is treated strictly as untrusted data and sanitized via `sanitizeUntrustedContextText()` before inclusion in extractive answers or optional cloud prompts.
- **Explicit Consent & Sensitive Exclusions:** Recording is disabled until onboarding consent is granted; incognito windows, password fields, auth/checkout flows, and banking/webmail/messaging domains are excluded automatically.
- **Optional Cloud AI Key Handling:** User-supplied Gemini API keys are transmitted only via the `x-goog-api-key` header when Cloud mode is explicitly enabled, and are excluded from exports and logs. Note that IndexedDB storage on the local device is not separately encrypted beyond OS profile/disk encryption.

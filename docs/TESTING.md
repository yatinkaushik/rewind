# Testing Strategy & Verification

## Test Suites
1. **Unit Tests (`tests/unit/`):**
   - `privacy.test.ts`: URL sanitization, internal scheme blocking, sensitive domain/host/path/title rules, per-site toggles, visible-text secret redaction.
   - `capture.test.ts`: Readability + fallback DOM extraction, password field refusal, form input exclusion, truncation metadata, SHA-256 content hashing, ~256-token chunking, page classification.
   - `search.test.ts`: Tokenizer, temporal/domain NL query parser, vector normalization & cosine similarity, RRF (`k=60`) fusion, runtime message validation, extractive QA & prompt guard.
2. **Integration Tests (`tests/integration/`):**
   - `db-and-search.test.ts`: Dexie IndexedDB transactions, content-hash deduplication, content replacement, durable queue crash recovery (`processing` -> `queued` with exponential backoff), hybrid BM25 + semantic search, cascading document deletion, history metadata import, retention cleanup, and safe JSON export (API keys stripped).
3. **Security Tests (`tests/security/`):**
   - `security.test.ts`: Malicious HTML/XSS neutralization, prototype-pollution & oversized message rejection, private messaging & OAuth URL exclusion, prompt injection sanitization, Gemini API key header-only transmission.
4. **End-to-End Tests (`tests/e2e/`):**
   - `extension.spec.ts`: Launches isolated Chromium profile via Playwright loading `.output/chrome-mv3`, verifying pre-onboarding consent gating, onboarding flow, article/product/job/SPA capture, password & private-message exclusions, side panel search, Ask AI citations, pause/resume, memory deletion, and persistence across browser restart.

## Running Tests
```bash
pnpm test        # Unit + integration + security tests
pnpm test:e2e    # Playwright MV3 extension E2E test
```

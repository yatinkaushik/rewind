# Rewind — Session Handoff & Task Tracker

**Last Updated:** 2026-12-13  
**Branch:** `main`  
**Status:** Initial Beta Release Candidate (`v0.1.0`) — Built, Verified, and Packaged Locally

## Task Tracker

| Area | Task | Status | Notes |
| :--- | :--- | :--- | :--- |
| Phase 0 | Environment, WXT, MV3 CSP, ONNX WASM asset routing | Completed and verified | Bundled `public/onnx/*` via `scripts/sync-onnx-assets.mjs`, `useWasmCache=false` |
| Phase 1 | WXT foundation (`background`, `content`, `offscreen`, `sidepanel`, `onboarding`, `options`) | Completed and verified | Strict TypeScript, theme support, error boundaries, runtime message validation |
| Phase 2 | Content capture & privacy engine (Readability + fallback, SPA, URL sanitizer, sensitive rules) | Completed and verified | Consent-gated; excludes incognito, password fields, banking/email/messaging/auth |
| Phase 3 | Dexie v2 IndexedDB schema, repository, cascading deletes, retention/budget, durable queue | Completed and verified | Crash recovery for stale `processing` locks, exponential backoff, backpressure |
| Phase 4 | Hybrid search (BM25 + 384-d vectors + RRF `k=60` + NL query parser) | Completed and verified | Optimized BM25 (`IDBKeyRange.only()`) & `O(top-K)` doc reads |
| Phase 5 | Conversational AI (local extractive RAG + opt-in Gemini adapter + prompt guard) | Completed and verified | Prompt-injection filtering, `x-goog-api-key` header, bounded context |
| Phase 6 | Side panel UI (Search, Ask AI, Timeline, Settings) + Onboarding + Options | Completed and verified | Keyboard navigation, live model status, JSON export (API key stripped) |
| Phase 7 | Unit, integration, security, and Playwright MV3 E2E tests | Completed and verified | 30/30 Vitest + 1/1 isolated Chromium E2E passed |
| Phase 8 | Scale benchmarks (100 / 1,000 / 10,000 docs) & relevance eval | Completed and verified | 10k hybrid p95 = 102.83 ms; Hybrid Recall@5 = 100% on synthetic eval |
| Phase 9 | Cross-browser validation (Chromium, Edge, Brave) | Completed and verified | Edge & Brave verified for extension load, service worker, `sidePanel`, `offscreen` |
| Phase 10 | Production hardening, `pnpm audit --prod`, docs, CI, beta ZIP | Completed and verified | Zero prod audit vulnerabilities; `.output/rewind-extension-0.1.0-chrome.zip` |
| Optional | Full cached offline `Xenova/all-MiniLM-L6-v2` browser inference latency benchmark | Deferred | Verified download progress to 50% in 60s window; full cached warm inference next |
| Optional | Local generative LLM (WebLLM / Chrome Built-in AI) | Deferred | Safe local extractive RAG active by default |

## Key Architecture Decisions
1. **Isolated ONNX Runtime Bundle:** Kept `@huggingface/transformers` out of `background.ts` via `src/ai/constants.ts`, reducing `background.js` from 72.32 MB to 151.36 kB.
2. **CSP-Safe WASM Configuration:** Disabled `env.useWasmCache` to avoid `blob:` factory URLs blocked by MV3 CSP, and mapped `wasmPaths` to `chrome.runtime.getURL('onnx/...')`.
3. **Prototype Pollution Fix (`Object.hasOwn`):** Fixed `validateRuntimeRequest` where `'__proto__' in obj` rejected legitimate `UPDATE_SETTINGS` payloads via `Object.prototype`.
4. **IndexedDB Search Scaling:** Switched BM25 lookups from `anyOf()` cursor spans to parallel `equals()` queries and `executeHybridSearch` to `O(top-K)` `bulkGet()` after scoring.

## Verification Commands & Actual Results
- `pnpm typecheck`: Passed (`0` errors).
- `pnpm test`: Passed (`5` files, `30/30` tests: unit, integration, security).
- `pnpm test:e2e`: Passed (`1/1` Playwright isolated-profile MV3 E2E test in `25.0s`).
- `pnpm build`: Passed (`1.40s`, `.output/chrome-mv3/`, `background.js` `151.36 kB`).
- `pnpm zip`: Passed (`.output/rewind-extension-0.1.0-chrome.zip`, `17.34 MB`).
- `pnpm bench`: Passed (10k hybrid warm p95 `102.83 ms`; 40-doc synthetic eval Recall@5 `100%` hybrid vs `78.6%` keyword-only).
- `pnpm audit --prod`: Passed (`No known vulnerabilities found`).

## Exact Commands to Resume Development
```bash
cd "d:\VS code\rewind"
pnpm install
pnpm typecheck
pnpm test
pnpm build
pnpm test:e2e
```

## Prioritized Next Tasks
1. Benchmark cold & warm `Xenova/all-MiniLM-L6-v2` embedding throughput inside an isolated Chromium profile once weights finish caching.
2. Add multi-browser Playwright E2E coverage for `msedge.exe` and `brave.exe` full capture flows.
3. Add optional Chrome Built-in AI / WebGPU local generative adapter behind capability detection.

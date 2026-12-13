# Changelog

## [0.2.0] - 2026-12-13
### Security & Data Integrity
- Enforced origin-aware cross-context sender authorization (`isAuthorizedSenderForRequest`) restricting webpage content scripts strictly to `CAPTURE_PAGE` and `GET_RECORDING_STATE`.
- Moved optional Gemini API keys to `chrome.storage.session` by default (cleared on browser close), with explicit user opt-in for optional IndexedDB persistence, and stripped API keys from `GET_SETTINGS` responses and error strings.
- Removed `<all_urls>` `web_accessible_resources` exposure from `manifest.json`.
- Excluded `[contenteditable]`, `[hidden]`, `[aria-hidden="true"]`, inline `display:none`/`visibility:hidden`, and `.sr-only` elements from page extraction.
- Added HTTP(S) protocol verification (`isSafeHttpUrl`) on all UI link navigation handlers.
- Scrubbed citations referencing deleted documents inside `deleteDocumentCascade()`.
- Replaced `setTimeout` test sleeps in `DurableIndexingQueue` tests with an injected deterministic clock (`nowFn`).

### AI Inference, Performance & Bundle Optimization
- Fixed ONNX Runtime Web `.asyncify` factory/binary routing (`webgpuInit` support + WASM SIMD) and verified end-to-end `Xenova/all-MiniLM-L6-v2` inference and offline caching in isolated Chromium.
- Switched primary local inference backend to WASM SIMD (`24.1 ms` p50 single-query embed, `38.8 docs/s` batch) after empirical Chromium benchmarking showed 5x lower latency than WebGPU (`181.3 ms` p50) on 22M-param short sequences.
- Pruned duplicate Vite `assets/ort-wasm*.wasm` and unused JSEP/base WASM binaries, cutting unpacked extension size by **60.4%** (`70.61 MB` -> `27.98 MB`).
- Raised semantic vector `minScore` threshold (`0.12` -> `0.22`) to curb false semantic hits on zero-result queries.

### UI & Release Readiness
- Added stale-response guard (`searchSeq`) in `useRewindStore`, unobtrusive model status banner in Search, single-line `Local Extractive` badge, and safe inline bold rendering in `AskAiView`.
- Added real Chromium 100-doc / 62-query relevance evaluation, cross-browser Edge/Brave E2E verification, troubleshooting guide, beta testing guide, and issue templates.

## [0.1.0] - 2026-12-13
### Added
- Initial WXT Manifest V3 build, privacy-first capture engine, Dexie v2 storage, hybrid BM25+vector RRF search, local extractive & opt-in Gemini Ask AI, and test suites.

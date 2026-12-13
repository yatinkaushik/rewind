# Changelog

## [0.1.0] - 2026-12-13
### Added
- WXT Manifest V3 browser extension foundation (`background`, `content`, `offscreen`, `sidepanel`, `onboarding`, `options`).
- Privacy-first capture engine with Readability + structured fallback extractors, SPA navigation hooks, URL sanitization, sensitive-domain/path/DOM exclusions, and visible-secret redaction.
- Versioned Dexie.js IndexedDB storage (`v2`), content-hash deduplication, history metadata import, cascading deletion, retention/budget cleanup, and durable MV3 indexing queue.
- Hybrid retrieval engine combining BM25 (`IDBKeyRange.only()` parallel term lookups), 384-d cosine vector similarity (`Float32Array` cache), Reciprocal Rank Fusion (`k = 60`), and natural-language temporal/domain query parsing.
- Grounded Ask AI with local extractive RAG synthesis, prompt-injection sanitization, and explicit opt-in Gemini REST adapter (`x-goog-api-key` header).
- Comprehensive Vitest unit/integration/security tests, Playwright MV3 E2E suite, benchmark suite, and relevance evaluation script.

# Roadmap

## Completed (v0.1.0 Beta)
- WXT Manifest V3 extension foundation (Background, Content Script, Offscreen Document, Side Panel, Onboarding, Options)
- Privacy-first capture engine with Readability + structured fallback + SPA route tracking
- Conservative sensitive-site exclusions, URL sanitization, password/auth/checkout guards, visible-text secret scrubbing
- Dexie v2 IndexedDB schema, content-hash deduplication, cascading deletes, retention & storage budget enforcement
- Crash-recoverable MV3 indexing queue with exponential backoff and backpressure
- Hybrid retrieval (BM25 + 384-d embeddings via Transformers.js / ONNX Runtime Web + Reciprocal Rank Fusion k=60 + NL temporal/domain parser)
- Local extractive Ask AI + explicit opt-in Gemini cloud adapter with prompt-injection defense
- Unit, integration, security, and isolated-profile Playwright E2E test suites + benchmark & relevance evaluation scripts

## Planned Next
- Full end-to-end cached offline `Xenova/all-MiniLM-L6-v2` browser inference benchmark (warm WebGPU vs WASM)
- Optional local generative inference via WebLLM / Chrome Built-in AI (`LanguageModel` API) when hardware permits
- Incremental vector compression / approximate nearest neighbor (HNSW) if scaling beyond 50,000 chunks
- Automated `pnpm audit` gate and Chrome Web Store submission checklist

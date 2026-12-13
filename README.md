# Rewind — Local-First AI Browser Memory (`v0.2.0` Beta)

**Never lose anything you find online.**

Rewind is a privacy-first, local-first Manifest V3 browser extension that captures and indexes the meaningful text of webpages you visit inside your browser's IndexedDB so you can retrieve them with natural language search and grounded conversational recall.

## Verified Features
- **Consent-Gated Privacy Engine:** Nothing is recorded until onboarding consent is granted. Automatically excludes banking, webmail, private messaging, login/checkout pages, password fields, `contenteditable` user inputs, hidden DOM text, and incognito windows, and strips URL credentials/auth/tracking tokens.
- **Local IndexedDB Storage (Dexie v2):** Content-hash deduplication, visit history, cascading deletion (including conversation citation scrubbing), configurable retention (`90` days default) & storage budget (`500 MB` default), safe JSON export (API keys excluded), and optional `history` metadata import.
- **Local AI Semantic + Hybrid Search:** Runs `Xenova/all-MiniLM-L6-v2` (384-d quantized embeddings) locally in an MV3 offscreen document via ONNX Runtime Web WASM SIMD (with WebGPU fallback), fused with parallel `IDBKeyRange.only()` BM25 keyword retrieval using Reciprocal Rank Fusion (`k = 60`) and natural-language date/domain query parsing. Works completely offline after initial model caching.
- **Grounded Ask AI:** Default zero-LLM `Local Extractive` synthesis with clickable `[N]` source citations, plus an optional explicit opt-in Gemini cloud adapter (`chrome.storage.session` key storage by default, `x-goog-api-key` header, prompt-injection sanitization).
- **Compact Side Panel UI:** Responsive `320px–500px+` Search, Ask AI, Timeline, and Settings views with Light/Dark/System themes and keyboard navigation.

## Screenshots (Captured from Running Extension)
![Rewind Search Light](docs/screenshots/sidepanel-search-light.png)
![Rewind Search Dark](docs/screenshots/sidepanel-search-dark.png)
![Rewind Ask AI](docs/screenshots/sidepanel-ask-ai.png)
![Rewind Timeline](docs/screenshots/sidepanel-timeline.png)
![Rewind Settings](docs/screenshots/sidepanel-settings.png)

## Architecture
```mermaid
flowchart LR
  Web["Webpages (HTTP/HTTPS)"] -->|"Isolated Content Script"| Extract["Readability + Fallback (No Inputs/Hidden DOM)"]
  Extract -->|"Origin-Authorized Messaging"| BG["MV3 Service Worker (~154 kB)"]
  BG -->|"Privacy Rules & URL Sanitizer"| DB["Dexie IndexedDB"]
  BG -->|"Offscreen Bridge"| Offscreen["Offscreen Document (Transformers.js WASM/WebGPU)"]
  Offscreen --> DB
  UI["Side Panel / Onboarding / Options"] -->|"Hybrid RRF Search & Ask AI"| BG
```

## Real Browser Benchmarks & Relevance
Measured inside isolated Chromium (`HeadlessChrome/159.0.0.0`) with production `Xenova/all-MiniLM-L6-v2`:
- **WASM SIMD Inference:** Cold init `5,221 ms`, Cached init `1,097 ms`, Query embed p50 **`24.1 ms`** (`p95 104.9 ms`), Batch throughput **`38.8 docs/sec`** (5x faster than WebGPU `181.3 ms` p50 on this compact encoder).
- **Chromium IndexedDB Scale (Warm Retrieval p95):** `4.7 ms` @ 100 docs, `13.1 ms` @ 1,000 docs, `127.4 ms` @ 10,000 docs.
- **100-Doc / 62-Query Real-Model Relevance Evaluation:**
  - English overall (51 queries): BM25 Recall@5 `94.1%` (MRR `0.913`) -> **Hybrid RRF Recall@5 `100.0%` (`96.1%` Recall@1, MRR `0.980`)**.
  - Held-out English split (15 queries): **100.0% Recall@1 & Recall@5, MRR `1.000`**.
  - Hindi/Hinglish (6 queries): Hybrid Recall@5 `50.0%` (MRR `0.435`) — `all-MiniLM-L6-v2` is English-centric.

## Installation (Unpacked Beta)
See [docs/INSTALLATION.md](docs/INSTALLATION.md) and [docs/BETA_TESTING.md](docs/BETA_TESTING.md):
```bash
pnpm install
pnpm build
```
Load `.output/chrome-mv3/` (`27.98 MB`) via **Developer mode -> Load unpacked** in `chrome://extensions`, `edge://extensions`, or `brave://extensions`.

## Development Commands
```bash
pnpm typecheck     # Strict TypeScript check
pnpm test          # Vitest unit, integration, and security suites
pnpm test:e2e      # Playwright isolated Chromium E2E + real model & offline tests
pnpm build         # Build production MV3 extension (.output/chrome-mv3/)
pnpm zip           # Package beta distribution ZIP (.output/)
pnpm bench         # Node isolated algorithm & scaling benchmarks
```

## Documentation
- [PRD](docs/PRD.md) · [Architecture](docs/ARCHITECTURE.md) · [Privacy](docs/PRIVACY.md) · [Threat Model](docs/THREAT_MODEL.md)
- [Database](docs/DATABASE.md) · [AI & Search](docs/AI_SEARCH.md) · [Benchmarks](docs/BENCHMARKS.md) · [Browser Compatibility](docs/BROWSER_COMPATIBILITY.md)
- [Testing](docs/TESTING.md) · [Troubleshooting](docs/TROUBLESHOOTING.md) · [Beta Testing](docs/BETA_TESTING.md) · [Known Limitations](docs/KNOWN_LIMITATIONS.md)
- Licensed under [MIT](LICENSE).

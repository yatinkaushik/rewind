# Rewind — Local-First AI Browser Memory

**Never lose anything you find online.**

Rewind is a privacy-first, local-first Manifest V3 browser extension that indexes the meaningful content of webpages you visit inside your browser's IndexedDB so you can retrieve them using natural language search and grounded conversational AI.

## Features
- **Privacy-First Capture:** Consent-gated recording (nothing recorded until onboarding consent), Readability + structured fallback extraction, SPA navigation detection, URL credential/token sanitization, and automatic exclusion of banking, webmail, private messaging, login/checkout pages, password fields, and incognito windows.
- **Local IndexedDB Storage (Dexie.js):** Content-hash deduplication, visit tracking, cascading deletion, configurable retention (90 days default) & storage budget (500 MB default), JSON export (API keys stripped), and optional `history` metadata import.
- **Hybrid Search (BM25 + 384-d Vectors + RRF k=60):** Parallel `IDBKeyRange.only()` BM25 keyword retrieval fused with local semantic embeddings (`Xenova/all-MiniLM-L6-v2` in an MV3 offscreen document) and natural-language temporal/site query parsing.
- **Grounded Ask AI:** Local zero-LLM extractive answer synthesis with clickable citations by default, plus an optional explicit opt-in Gemini cloud adapter (`x-goog-api-key` header) protected by prompt-injection sanitization.
- **Compact Side Panel UI:** Search, Ask AI, Timeline, and Settings views with dark/light/system themes and keyboard navigation.

## Architecture
```mermaid
flowchart LR
  Web["Webpages"] -->|"Content Script (Isolated)"| Extract["Readability + Fallback"]
  Extract -->|"Validated Message"| BG["MV3 Service Worker"]
  BG -->|"Privacy Rules"| DB["Dexie IndexedDB"]
  BG -->|"Offscreen Bridge"| Offscreen["Offscreen Document (Transformers.js ONNX)"]
  Offscreen --> DB
  UI["Side Panel (React + Zustand)"] -->|"Hybrid RRF Search & Ask AI"| BG
```

## Technology Stack
- **Extension:** WXT `0.21.5`, Manifest V3, TypeScript (`strict: true`)
- **UI:** React 19, Tailwind CSS v4, Lucide Icons, Zustand
- **Storage & Parsing:** Dexie.js `4.4.7`, `@mozilla/readability` `0.6.0`
- **Local AI:** `@huggingface/transformers` `4.3.2`, ONNX Runtime Web
- **Testing:** Vitest `3.2.7`, `fake-indexeddb`, `jsdom`, Playwright `1.66.0`

## Development Commands
```bash
pnpm install        # Install dependencies, sync ONNX runtime assets, run wxt prepare
pnpm dev            # Run WXT development build
pnpm build          # Build production MV3 extension to .output/chrome-mv3/
pnpm zip            # Package beta extension ZIP to .output/
pnpm typecheck      # Strict TypeScript check
pnpm test           # Unit, integration, and security tests
pnpm test:e2e       # Playwright isolated-profile MV3 extension E2E test
pnpm bench          # Run scale benchmarks & relevance evaluation
```

## Installation (Unpacked Beta)
1. Run `pnpm install && pnpm build`.
2. Open `chrome://extensions`, `edge://extensions`, or `brave://extensions` and enable **Developer mode**.
3. Click **Load unpacked** and select `.output/chrome-mv3/`.
4. Complete the Onboarding tab to grant explicit recording consent.

## Measured Performance & Evaluation
Measured via `pnpm bench` (Node `v24.14.0`, `fake-indexeddb/auto`, deterministic 384-d vectors):
- **Extraction (jsdom):** p50 `6.16 ms`, p95 `11.77 ms` | **Chunking:** p50 `0.32 ms`, p95 `0.59 ms`
- **100 docs:** Hybrid warm p95 `9.36 ms` (`0.29 MB`)
- **1,000 docs:** Hybrid warm p95 `27.69 ms` (`2.89 MB`)
- **10,000 docs:** Hybrid warm p95 `102.83 ms` (`28.98 MB`)
- **Relevance Evaluation (40-doc corpus, 14 NL/paraphrase queries, concept-projected 384-d vectors):**
  - Keyword-only (BM25): Recall@5 `78.6%`, MRR `0.786`
  - Hybrid RRF (`k=60`): Recall@5 `100.0%`, MRR `1.000`

## Documentation & Known Limitations
- See [docs/PRD.md](docs/PRD.md), [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/PRIVACY.md](docs/PRIVACY.md), [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md), [docs/BENCHMARKS.md](docs/BENCHMARKS.md), [docs/BROWSER_COMPATIBILITY.md](docs/BROWSER_COMPATIBILITY.md), and [docs/KNOWN_LIMITATIONS.md](docs/KNOWN_LIMITATIONS.md).
- Licensed under [MIT](LICENSE).

# Rewind — Local-First AI Browser Memory (`v0.4.0` Beta)

**Never lose anything you find online.**

Rewind is a privacy-first, local-first Manifest V3 browser extension that captures and indexes the meaningful text of webpages and PDFs you view inside your browser's IndexedDB so you can retrieve them with natural language search, related-memory discovery, page version diffs, topic collections, session history, and context-aware conversational recall.

## Verified Features
- **Consent-Gated Privacy Engine:** Nothing is recorded until onboarding consent is granted. Automatically excludes banking, webmail, private messaging, login/checkout pages, password fields, `contenteditable` user inputs, `[role="textbox"]`, inline and computed-stylesheet hidden DOM text, and incognito windows, while stripping URL credentials/auth/tracking tokens.
- **Local IndexedDB Storage (Dexie v5):** Content-hash deduplication, visit history, cascading deletion (redacting both citations and stored response excerpts), configurable retention (`90` days default) & storage budget (`500 MB` default), and optional `history` metadata import.
- **English + Optional Multilingual Local AI:** Runs `Xenova/all-MiniLM-L6-v2` (~22 MB, English default) or optional `Xenova/multilingual-e5-small` (~113 MB, 100+ languages including Hindi & Hinglish, with safe queue re-indexing migration) inside an MV3 offscreen document via ONNX Runtime Web WASM SIMD (WebGPU fallback). Fused with parallel `IDBKeyRange.only()` BM25 keyword retrieval using Reciprocal Rank Fusion (`k = 60`), Hinglish/local-TZ date range parsing, quoted phrase & entity matching, and calibrated semantic thresholds. Works offline after initial model caching.
- **Context-Aware Conversational Memory:** Ask AI resolves follow-up references (`"the second one"`, `"what about the other company?"`, `"that article"`) against bounded conversation history and citations, deduplicates sources, supports conversation rename/deletion, and preserves strict local extractive synthesis vs optional opt-in Gemini cloud mode.
- **Related Memories & Incremental Knowledge Graph:** Connects related pages using extracted technical entities, model-compatible vector similarity, collections, domains, and ±40m browsing session windows (`<= 8` edges/doc, `<= 12,000` global edges, zero full-corpus rebuilds).
- **Page Version Tracking:** Captures previous snapshots on revisits when `contentHash` changes (no background polling), computes line/sentence diffs (`Timeline -> Versions`), enforces `maxVersionsPerDoc` (default `5`), accounts for version bytes in storage budget, and cascades deletes.
- **PDF Memory Support:** Extract local `.pdf` files and cookieless (`credentials: 'omit'`) public HTTP(S) PDFs via bundled `pdfjs-dist` (`25 MB` / `120 pages` limits) with page-numbered chunking & citations (`p. N`), scanned-PDF detection, and password/malformed protection.
- **Address Bar Omnibox (`rw`), Smart Collections & Sessions:** Type `rw <query>` in the address bar; manage manual collections + incremental cosine topic clusters; review `Timeline -> Sessions` with selective multi-tab reopen confirmation; export/import validated `rewind-backup` v1 JSON archives.

## Screenshots (Captured from Running Extension)
![Rewind Search Light](docs/screenshots/sidepanel-search-light.png)
![Rewind Search Dark](docs/screenshots/sidepanel-search-dark.png)
![Rewind Topics](docs/screenshots/sidepanel-collections.png)
![Rewind Sessions](docs/screenshots/sidepanel-sessions.png)
![Rewind Ask AI](docs/screenshots/sidepanel-ask-ai.png)
![Rewind Settings](docs/screenshots/sidepanel-settings.png)

## Architecture
```mermaid
flowchart LR
  Web["Webpages (HTTP/HTTPS)"] -->|"Isolated Content Script"| Extract["Readability + Computed-Style Privacy Stripper"]
  PDF["Local / Public PDF"] -->|"Local PDF.js Legacy Worker"| ExtractPdf["Page-Numbered Extractor (No JS/XFA)"]
  Extract -->|"Origin-Authorized Messaging"| BG["MV3 Service Worker (194 kB)"]
  ExtractPdf --> BG
  BG -->|"Privacy Engine & Dexie v5"| DB["IndexedDB (Docs, Versions, Graph, Collections, Visits)"]
  BG -->|"Offscreen Bridge"| Offscreen["Offscreen Document (Transformers.js WASM SIMD)"]
  Offscreen --> DB
  Omni["Omnibox (rw)"] --> BG
  UI["Side Panel (Search / Ask AI / Topics / Timeline+Sessions+Versions / Settings)"] --> BG
```

## Real Browser Benchmarks & Scale
Measured inside isolated Chromium (`HeadlessChrome/159.0.0.0`):
- **WASM SIMD Inference (`all-MiniLM-L6-v2`):** Cold init `5,221 ms`, Cached init `1,097 ms`, Query embed p50 **`24.1 ms`** (`p95 104.9 ms`), Batch throughput **`38.8 docs/sec`**.
- **Multilingual Chromium Evaluation (108 docs / 34 Hindi, Hinglish & mixed queries):** Optional **`multilingual-e5-small`** Hybrid + Ranking achieves **Recall@5 `100.0%` (`0` misses)**, Held-out 10-query **Recall@5 `100.0%`**, `MRR 0.900`, `nDCG@5 0.892`, English 25-query sample **Recall@5 `100.0%`**; offline cached init + embed `3,021 ms`.
- **English 100-Doc / 51-Query Relevance (`all-MiniLM-L6-v2`):** Hybrid RRF Recall@5 **`100.0%`** (`96.1%` R@1, `MRR 0.980`); Held-out 15 queries **`100.0%` R@1 & R@5**.
- **Chromium IndexedDB Synthetic Scale (`benchmarks/run-scale-50k.mjs`, 384-d deterministic vectors):**
  - `10,000` docs: cold init+search `479.6 ms`, warm `p50/p95/p99` **`107.7 / 191.2 / 219.9 ms`**, JS Heap `31.15 MB`.
  - `25,000` docs: cold init+search `891.1 ms`, warm `p50/p95/p99` **`244.8 / 324.6 / 358.0 ms`**, JS Heap `52.64 MB`.
  - `50,000` docs: cold init+search `1,644.3 ms`, warm `p50/p95/p99` **`406.6 / 543.6 / 588.8 ms`**, JS Heap `97.06 MB`, incremental clustering `11.4 ms` p50.

## Installation (Unpacked Beta)
See [docs/INSTALLATION.md](docs/INSTALLATION.md) and [docs/BETA_TESTING.md](docs/BETA_TESTING.md):
```bash
pnpm install
pnpm build
```
Load `.output/chrome-mv3/` (`30.01 MB`) via **Developer mode -> Load unpacked** in `chrome://extensions`, `edge://extensions`, or `brave://extensions`.

## Development Commands
```bash
pnpm typecheck     # Strict TypeScript check
pnpm test          # Vitest unit, integration, and security suites (49 tests)
pnpm test:e2e      # Playwright isolated Chromium E2E + real model & offline tests
pnpm build         # Build production MV3 extension (.output/chrome-mv3/)
pnpm zip           # Package beta distribution ZIP (.output/rewind-extension-0.4.0-chrome.zip)
pnpm bench         # Node isolated algorithm & scaling benchmarks
```

## Documentation
- [Code Audit](docs/CODE_AUDIT.md) · [Architecture](docs/ARCHITECTURE.md) · [Encrypted Vault Design](docs/ENCRYPTED_VAULT_DESIGN.md) · [Threat Model](docs/THREAT_MODEL.md)
- [Database](docs/DATABASE.md) · [AI & Search](docs/AI_SEARCH.md) · [Benchmarks](docs/BENCHMARKS.md) · [Browser Compatibility](docs/BROWSER_COMPATIBILITY.md)
- [Testing](docs/TESTING.md) · [Troubleshooting](docs/TROUBLESHOOTING.md) · [Beta Testing](docs/BETA_TESTING.md) · [Known Limitations](docs/KNOWN_LIMITATIONS.md)
- Licensed under [MIT](LICENSE).

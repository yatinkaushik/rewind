# Rewind — Local-First AI Browser Memory (`v0.6.0` Beta)

**Never lose anything you find online.**

Rewind is a privacy-first, local-first Manifest V3 browser extension that captures and indexes the meaningful text of webpages and PDFs you view inside your browser's IndexedDB (optionally encrypted at rest with **AES-GCM-256**) so you can retrieve them with natural language search, related-memory discovery, page version diffs, topic collections, session history, and context-aware conversational recall.

## Verified Features
- **Consent-Gated Privacy Engine:** Nothing is recorded until onboarding consent is granted. Automatically excludes banking, webmail, private messaging, login/checkout pages, password fields, `contenteditable` user inputs, `[role="textbox"]`, inline and computed-stylesheet hidden DOM text, and incognito windows, while stripping URL credentials/auth/tracking tokens.
- **Optional Encrypted Memory Vault & `.rwvault` Backups:** Encrypts documents, visits, chunks, `int8_q1` vectors, HMAC-blinded keyword postings, collections, graph edges, versions, blocked domains, and chat history with **AES-GCM-256** (`PBKDF2-SHA256` `600,000` iter + HKDF subkeys + per-record AAD). Unlocked keys live strictly in volatile service-worker RAM (locking automatically on restart, SW suspension, inactivity timeout, or manual Lock) with crash-safe resumable `v5 -> v6` migration and optional 256-bit recovery key ([docs/VAULT_SECURITY.md](docs/VAULT_SECURITY.md)).
- **Local IndexedDB Storage (Dexie v6) & INT8 Quantization:** Symmetric `int8_q1` vector quantization cuts vector storage by **~74%** with zero Recall@5/MRR regression; includes content-hash deduplication, cascading citation/transcript redaction, configurable retention (`90` days) & budget (`500 MB`), and optional `history` metadata import.
- **English + Optional Multilingual Local AI:** Runs `Xenova/all-MiniLM-L6-v2` (~22 MB, English default) or optional `Xenova/multilingual-e5-small` (~113 MB, 100+ languages including Hindi & Hinglish) inside an MV3 offscreen document via ONNX Runtime Web WASM SIMD. Fused with bitmask BM25 keyword retrieval using Reciprocal Rank Fusion (`k = 60`), Hinglish/local-TZ date parsing, `-domain.tld` / `type:pdf` negative/source filters, cross-URL near-duplicate suppression, and offline inference after caching.
- **Context-Aware Conversational Memory:** Ask AI resolves follow-up references, supports topic-collection scoping, local extractive synthesis (default), capability-gated Chrome Built-in AI (`LanguageModel` when supported), and optional opt-in Gemini BYOK.
- **Related Memories, Page Versions, PDFs, Omnibox (`rw`), Smart Collections & Sessions:** Local entity+vector knowledge graph, revisit diffs, PDF.js extraction with page citations (`p. N`), `rw` omnibox suggestions, incremental topic clusters, `Visits | Sessions`, and `.rwvault` / `.json` backups.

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
- **Chromium IndexedDB 100k Scale & INT8 Evaluation (`benchmarks/run-scale-100k.mjs`, 384-d `int8_q1` packed matrix):**
  - `1,000` docs: warm `p50/p95` **`4.5 / 6.7 ms`** (`11.1 ms` p95 encrypted Vault)
  - `10,000` docs: warm `p50/p95` **`19.2 / 28.9 ms`**, packed vector cache `4.62 MB`, JS Heap `17.87 MB`.
  - `25,000` docs: warm `p50/p95` **`64.2 / 114.0 ms`**, packed vector cache `11.54 MB`, JS Heap `33.85 MB`.
  - `50,000` docs: warm `p50/p95` **`137.4 / 222.6 ms`**, packed vector cache `23.08 MB`, JS Heap `53.95 MB`.
  - `100,000` docs: warm `p50/p95` **`260.8 / 300.2 ms`**, packed vector cache `46.16 MB`, JS Heap `108.65 MB`.

## Installation (Unpacked Beta)
See [docs/INSTALLATION.md](docs/INSTALLATION.md) and [docs/BETA_TESTING.md](docs/BETA_TESTING.md):
```bash
pnpm install
pnpm build
```
Load `.output/chrome-mv3/` (`30.10 MB`) via **Developer mode -> Load unpacked** in `chrome://extensions`, `edge://extensions`, or `brave://extensions`.

## Development Commands
```bash
pnpm typecheck     # Strict TypeScript check
pnpm test          # Vitest unit, integration, and security suites (58 tests)
pnpm test:e2e      # Playwright isolated Chromium E2E, Vault E2E & real model offline tests (3 specs)
pnpm build         # Build production MV3 extension (.output/chrome-mv3/)
pnpm zip           # Package beta distribution ZIP (.output/rewind-extension-0.6.0-chrome.zip)
pnpm bench         # Node isolated algorithm & scaling benchmarks
```

## Documentation
- [Vault Security](docs/VAULT_SECURITY.md) · [Vault Migration](docs/VAULT_MIGRATION.md) · [Vault Limitations](docs/VAULT_LIMITATIONS.md) · [Threat Model](docs/THREAT_MODEL.md)
- [Architecture](docs/ARCHITECTURE.md) · [Database](docs/DATABASE.md) · [AI & Search](docs/AI_SEARCH.md) · [Benchmarks](docs/BENCHMARKS.md)
- [Browser Compatibility](docs/BROWSER_COMPATIBILITY.md) · [Testing](docs/TESTING.md) · [Launch Kit](docs/LAUNCH.md) · [Known Limitations](docs/KNOWN_LIMITATIONS.md)
- Licensed under [MIT](LICENSE).

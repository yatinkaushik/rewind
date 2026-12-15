# Rewind — Local-First AI Browser Memory (`v0.7.0-rc`)

**Never lose anything you find online.**

Rewind is a privacy-first, local-first Manifest V3 browser extension that captures and indexes the meaningful text of webpages and PDFs you view inside your browser's IndexedDB (optionally encrypted at rest with **AES-GCM-256**) so you can retrieve them with natural language search, related-memory discovery, page version diffs, topic collections, session history, and context-aware conversational recall.

## Verified Features
- **Consent-Gated Privacy Engine:** Nothing is recorded until onboarding consent is granted. Automatically excludes banking, webmail, private messaging, login/checkout pages, password fields, `contenteditable` inputs, `[role="textbox"]`, inline and computed-stylesheet hidden DOM text, and incognito windows, while stripping URL credentials/auth/tracking tokens.
- **Hardened Optional Encrypted Memory Vault & `.rwvault` Backups (`v0.7.0`):**
  - Encrypts all 14 user data tables (`documents`, `visits`, `chunks`, `int8_q1` vectors, HMAC-blinded keyword postings, `collections`, `collectionItems`, `graphEdges`, `documentVersions`, `blockedDomains`, `conversations`, `messages`, and persisted `settings` secrets) with **AES-GCM-256** (`PBKDF2-SHA256` `600,000` iter + HKDF subkeys + per-record AAD).
  - Volatile RAM-only keys fail closed on restart, SW suspension, inactivity timeout, or manual Lock; monotonic `lockEpoch` and UI `vaultEpoch` checks abort in-flight Search, Ask AI, Indexing Queue, and Backup operations cleanly (`docs/VAULT_SECURITY_REVIEW.md`).
- **Local IndexedDB Storage (Dexie v6) & INT8 Quantization:** Symmetric `int8_q1` vector quantization cuts vector storage by **~74%** with zero Recall@5/MRR degradation; includes content-hash deduplication, cascading citation/transcript redaction, per-document serialized tab capture locks, configurable retention (`90` days) & budget (`500 MB`), and optional `history` metadata import.
- **English + Optional Multilingual Local AI:** Runs `Xenova/all-MiniLM-L6-v2` (~22 MB, English default) or optional `Xenova/multilingual-e5-small` (~113 MB, 100+ languages including Hindi & Hinglish) inside an MV3 offscreen document via ONNX Runtime Web WASM SIMD. Fused with bitmask BM25 keyword retrieval using Reciprocal Rank Fusion (`k = 60`), Hinglish/local-TZ date parsing, `-domain.tld` / `type:pdf` negative/source filters, cross-URL near-duplicate suppression, calibrated zero-result confidence gating (`0.0%` false positives), and offline inference after caching.
- **Context-Aware Conversational Memory:** Ask AI resolves follow-up references, supports topic-collection scoping, local extractive synthesis (default), capability-gated Chrome Built-in AI (`LanguageModel` when provisioned), and optional opt-in Gemini BYOK.
- **Related Memories, Page Versions, PDFs, Omnibox (`rw`), Smart Collections & Sessions:** Local entity+vector knowledge graph, revisit diffs, PDF.js extraction with page citations (`p. N`), `rw` omnibox suggestions, incremental topic clusters, `Visits | Sessions`, and `.rwvault` / `.rwbackup` restore.

## Screenshots (Captured from Running Extension)
![Rewind Search Light](docs/screenshots/sidepanel-search-light.png)
![Rewind Search Dark](docs/screenshots/sidepanel-search-dark.png)
![Rewind Ask AI](docs/screenshots/ask-ai-light.png)
![Rewind Vault Lock Screen](docs/screenshots/vault-lock-dark.png)
![Rewind Topics](docs/screenshots/sidepanel-collections.png)
![Rewind Sessions](docs/screenshots/sidepanel-sessions.png)
![Rewind Timeline Dark](docs/screenshots/timeline-dark.png)
![Rewind Settings](docs/screenshots/sidepanel-settings.png)

## Architecture
```mermaid
flowchart LR
  Web["Webpages (HTTP/HTTPS)"] -->|"Isolated Content Script"| Extract["Readability + Computed-Style Privacy Stripper"]
  PDF["Local / Public PDF"] -->|"Local PDF.js Legacy Worker"| ExtractPdf["Page-Numbered Extractor (No JS/XFA)"]
  Extract -->|"Origin-Authorized Messaging"| BG["MV3 Service Worker (Vault LockEpoch + Queue)"]
  ExtractPdf --> BG
  BG -->|"Privacy Engine & Dexie v6"| DB["IndexedDB (AES-GCM-256 Vault + INT8 Vectors)"]
  BG -->|"Offscreen Bridge"| Offscreen["Offscreen Document (Transformers.js WASM SIMD)"]
  Offscreen --> DB
  Omni["Omnibox (rw)"] --> BG
  UI["Side Panel (Search / Ask AI / Topics / Timeline+Sessions+Versions / Settings)"] --> BG
```

## Real Browser Benchmarks & Scale (Verified in Chromium 159)
- **WASM SIMD Inference (`all-MiniLM-L6-v2`):** Cold init `5,221 ms`, Cached init `1,097 ms`, Query embed p50 **`24.1 ms`** (`p95 104.9 ms`), Batch throughput **`38.8 docs/sec`**.
- **Multilingual & Held-Out Relevance (`multilingual-e5-small` WASM):**
  - 108 docs / 34 Hindi, Hinglish & mixed queries: Hybrid Recall@5 **`100.0%`**, `MRR 0.907`, `nDCG@5 0.900`.
  - 22 unseen held-out multi-domain/filter/Hindi queries + 4 zero-result traps: **Recall@5 `90.9%`**, `MRR 0.856`, `nDCG@5 0.866`, **Zero-result false-positive rate `0.0%`** (`0/4`).
- **Full Multi-Chunk Encrypted Vault Migration (`600,000` PBKDF2 + AES-GCM-256 + `int8_q1`, `~2.33 chunks/doc`):**
  - `1,000` docs (18,437 rows): enable **`10.97 s`**, disable **`10.63 s`**, warm encrypted search **`6.1 / 24.5 ms` (`p50/p95`)**.
  - `5,000` docs (91,903 rows): enable **`34.59 s`**, disable **`44.61 s`**, warm encrypted search **`16.6 / 104.1 ms` (`p50/p95`)**.
  - `10,000` docs (183,737 rows): enable **`93.83 s`**, warm encrypted search **`39.9 / 217.7 ms` (`p50/p95`)**.
- **Single-Vector 100k Chromium Scale (`benchmarks/run-scale-100k.mjs`, synthetic `int8_q1`):** `10,000` docs `28.9 ms` p95 · `25,000` docs `114.0 ms` p95 · `50,000` docs `222.6 ms` p95 · `100,000` docs **`300.2 ms` p95** (`46.16 MB` packed vector RAM).

## Installation & Development Commands
See [docs/INSTALLATION.md](docs/INSTALLATION.md) and [docs/BETA_TESTING.md](docs/BETA_TESTING.md):
```bash
pnpm install
pnpm typecheck     # Strict TypeScript check
pnpm test          # Vitest unit, integration, stress & adversarial security suites
pnpm test:e2e      # Playwright isolated Chromium E2E, Vault E2E & real MiniLM offline tests
pnpm build         # Build production MV3 extension (.output/chrome-mv3/)
pnpm zip           # Package beta distribution ZIP (.output/rewind-extension-0.7.0-chrome.zip)
```

## Documentation
- [Vault Security Review](docs/VAULT_SECURITY_REVIEW.md) · [Vault Security](docs/VAULT_SECURITY.md) · [Vault Migration](docs/VAULT_MIGRATION.md) · [Vault Limitations](docs/VAULT_LIMITATIONS.md) · [Threat Model](docs/THREAT_MODEL.md)
- [Architecture](docs/ARCHITECTURE.md) · [Database](docs/DATABASE.md) · [AI & Search](docs/AI_SEARCH.md) · [Benchmarks](docs/BENCHMARKS.md)
- [Browser Compatibility](docs/BROWSER_COMPATIBILITY.md) · [Installation](docs/INSTALLATION.md) · [Beta Testing](docs/BETA_TESTING.md) · [Launch Kit](docs/LAUNCH.md) · [Known Limitations](docs/KNOWN_LIMITATIONS.md)
- Licensed under [MIT](LICENSE).

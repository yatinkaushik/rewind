# Rewind — Local-First AI Browser Memory

> **Never lose anything you find online.**

![Release](https://img.shields.io/badge/release-v0.7.2--rc.1%20pre--release-blue)
![Manifest V3](https://img.shields.io/badge/Manifest-V3-green)
![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)
![Storage](https://img.shields.io/badge/Storage-Local%20IndexedDB%20%2B%20AES--GCM--256-black)
![Local AI](https://img.shields.io/badge/Embeddings-ONNX%20WASM%20SIMD-purple)

Rewind is a privacy-first, local-first Manifest V3 browser extension for Chrome, Edge, and Brave that captures and indexes the meaningful content of webpages and PDFs you view inside your browser's IndexedDB—optionally encrypted at rest with **AES-GCM-256**—so you can recover anything you read via natural language search, multilingual retrieval, grounded Ask AI, page version diffs, smart collections, session reconstruction, and related-memory discovery.

---

## The Problem

Standard browser history indexes only **URLs and page titles**. It cannot answer everyday recall questions such as:
- *"That black winter jacket I saw last week under 2000 rupees"*
- *"The backend internship offering a 50000 stipend"*
- *"saste room jo office ke paas ho"* / *"database indexing ka article"*
- *"Which page inside that distributed architecture PDF talked about failover?"*

Cloud-hosted "AI history" tools solve recall by sending your entire browsing stream to remote servers. **Rewind** keeps all webpage extraction, chunking, embedding inference, vector storage, keyword indexing, and optional Vault encryption **100% locally inside your browser**. No mandatory account, no mandatory API key, and no mandatory backend.

---

## Key Features

- **Natural Language & Hybrid Search:** Fuses bitmask **BM25 keyword retrieval** with normalized 384-d **INT8 cosine similarity** via **Reciprocal Rank Fusion (`k = 60`)**, enriched with Hinglish/local-timezone temporal parsing (`yesterday`, `last week`, `aaj`, `kal`, `before lunch`), `-domain.tld` / `type:pdf` negative & source filters, exact quoted phrases, and cross-domain near-duplicate collapse.
- **English + Optional Multilingual Local AI (Offline-Capable):** Runs `Xenova/all-MiniLM-L6-v2` (~22 MB default) or optional `Xenova/multilingual-e5-small` (~113 MB for 100+ languages including Hindi Devanagari & Hinglish) inside an MV3 offscreen document via locally bundled ONNX Runtime Web WASM SIMD. Works completely offline after initial model caching.
- **Optional Encrypted Memory Vault (`AES-GCM-256`):** Client-side at-rest encryption across all 14 user tables using `PBKDF2-SHA256` (`600,000` iterations), non-extractable HKDF subkeys, HMAC-blinded keyword indexes, per-record AAD, optional 256-bit Recovery Key, monotonic `lockEpoch` race guards, fail-closed lock on restart/SW sleep/inactivity, and portable `.rwvault` encrypted backups.
- **Context-Aware Conversational Memory (Ask AI):** Resolves follow-ups (*"the second one"*, *"what about the other company?"*), scopes to topic collections, defaults to **Local Extractive Synthesis** with inline clickable citations (never inventing URLs), and supports capability-gated Chrome Built-in AI (`LanguageModel`) or explicit opt-in Gemini BYOK.
- **PDF Extraction & Page-Level Citations:** Local `pdfjs-dist` extraction for user-selected `.pdf` files and cookieless (`credentials: 'omit'`) public HTTP(S) PDFs with `[Page N]` chunking and `#page=N` citations (`25 MB` / `120` pages cap).
- **Smart Collections, Sessions, Page Versions & Knowledge Graph:** Incremental centroid topic clustering (`Topics`), temporal/semantic session reconstruction (`Visits | Sessions`), content-hash revisit diffs (`documentVersions`), incremental entity + vector related memories, and `rw` address-bar omnibox search.
- **Consent-Gated Privacy Engine:** Zero collection before onboarding consent. Automatically excludes incognito windows, `file://`/`chrome://` pages, password fields, form inputs, `contenteditable`/`[role="textbox"]`, inline & computed-stylesheet hidden DOM elements, checkout/auth paths, default banking/webmail/messaging domains, and private AI chat workspaces (`chatgpt.com`, `claude.ai`, `gemini.google.com`, `copilot.microsoft.com`, `perplexity.ai`, etc.) while offering explicit user-confirmed per-domain deletion and a **Repair Semantic Index** diagnostic panel.

---

## Screenshots (Synthetic Data — Running Extension)

| Search (Light) | Search (Dark) | Ask AI (Extractive + PDF Citations) | Vault Lock Screen (Fail-Closed) |
| :---: | :---: | :---: | :---: |
| ![Search Light](docs/screenshots/sidepanel-search-light.png) | ![Search Dark](docs/screenshots/sidepanel-search-dark.png) | ![Ask AI](docs/screenshots/ask-ai-light.png) | ![Vault Lock Dark](docs/screenshots/vault-lock-dark.png) |

| Topics & Auto-Clusters | Browsing Sessions | Timeline (Dark) | Settings & Vault Controls |
| :---: | :---: | :---: | :---: |
| ![Topics](docs/screenshots/sidepanel-collections.png) | ![Sessions](docs/screenshots/sidepanel-sessions.png) | ![Timeline Dark](docs/screenshots/timeline-dark.png) | ![Settings](docs/screenshots/sidepanel-settings.png) |

---

## System Architecture

```mermaid
flowchart LR
  Web["Webpages (HTTP/HTTPS)"] -->|"Isolated Content Script"| Extract["Readability + Privacy DOM Stripper"]
  PDF["Local / Public PDF"] -->|"Local PDF.js Worker"| ExtractPdf["Page-Numbered Extractor (No XFA/JS)"]
  Extract -->|"Origin-Validated Runtime IPC"| BG["MV3 Service Worker (LockEpoch + Durable Queue)"]
  ExtractPdf --> BG
  BG -->|"Privacy Rules & AES-GCM Vault"| DB["IndexedDB (Dexie v6 + INT8 Vectors)"]
  BG -->|"Offscreen Bridge"| Offscreen["Offscreen Document (Transformers.js WASM SIMD)"]
  Offscreen -->|"384-d Normalized Vectors"| DB
  Omni["Omnibox (rw)"] --> BG
  UI["Side Panel / Onboarding / Options (React + Zustand)"] -->|"vaultEpoch-Gated Store"| BG
```

### AI Retrieval Pipeline
1. **Query Interpretation (`src/search/query-parser.ts`):** Extracts local-timezone date ranges (`yesterday`, `last week`, `kal`, explicit ISO ranges), `site:`/`-domain` filters, `type:pdf`/`-pdf`, exact quoted phrases, and category hints.
2. **Dual Retrieval:** Executes bitmask BM25 keyword lookup (`KeywordPostingCache` — HMAC-SHA-256 blinded tokens when Vault is enabled) in parallel with packed contiguous `Int8Array` cosine scoring (`VectorIndexCache`).
3. **Hybrid Fusion & Calibration (`src/search/rrf.ts`):** Combines lexical and semantic rankings using RRF (`k = 60`), applying query-coverage lexical scaling, title/phrase/entity boosts, recency decay, calibrated per-model semantic confidence floors (`0.25` MiniLM / `0.81` Multilingual-E5-Small), and cross-URL near-duplicate collapse.

### Privacy & Encryption Architecture
- **Privacy Engine ([docs/PRIVACY.md](docs/PRIVACY.md)):** Enforces consent before capture, strips URL credentials/tokens/tracking query parameters, blocks sensitive domains/paths/password inputs before persistence, and scrubs accidental API keys/JWTs/card numbers from visible text. Automatic exclusions are heuristic and cannot guarantee 100% coverage of unlisted custom portals.
- **Encrypted Vault ([docs/VAULT_SECURITY.md](docs/VAULT_SECURITY.md), [docs/VAULT_MIGRATION.md](docs/VAULT_MIGRATION.md)):** Uses Web Crypto `PBKDF2-SHA256` (`600,000` iterations) to wrap a random 256-bit master secret, deriving separate non-extractable AES-GCM-256 (`encKey`) and HMAC-SHA-256 (`idxKey`) subkeys with per-record AAD (`rewind:v6:<table>:<recordId>`). Keys live strictly in volatile service-worker RAM and clear on lock/SW termination/restart. Observable disk metadata and remaining trade-offs are explicitly disclosed in [docs/VAULT_LIMITATIONS.md](docs/VAULT_LIMITATIONS.md) and [docs/VAULT_SECURITY_REVIEW.md](docs/VAULT_SECURITY_REVIEW.md).

---

## Technology Stack

- **Extension & UI:** WXT (`0.21.5`), Manifest V3, strict TypeScript (`5.9`), React `19`, Tailwind CSS `v4`, Zustand `5`, Lucide Icons
- **Local Storage & Parsing:** Dexie.js `4` (IndexedDB schema `v6`), `@mozilla/readability`, `pdfjs-dist` `6`
- **Local AI & Vector Search:** `@huggingface/transformers` `4`, `onnxruntime-web` WASM SIMD (bundled locally in `public/onnx/`), `int8_q1` scalar quantization, custom BM25 + RRF hybrid scorer
- **Testing & CI:** Vitest, Playwright Chromium (`--headless=new`), GitHub Actions

---

## Performance & Relevance Benchmarks

Measured inside isolated Chromium (`HeadlessChrome/159.0.0.0`; full tables and methodology in [docs/BENCHMARKS.md](docs/BENCHMARKS.md)):

| Benchmark Category | Scope & Conditions | Key Measured Result |
|---|---|---|
| **Local ONNX Inference** | Real `all-MiniLM-L6-v2` (WASM SIMD, Chrome MV3) | Cold init `5,221 ms`, cached `1,097 ms`, **query p50 `24.1 ms`**, batch `38.8 docs/s` |
| **INT8 Quantization Impact** | Real ONNX vectors (`int8_q1` vs Float32 baseline) | **~74% vector storage savings**, **0.0% Recall@5/MRR degradation** (`100%` top-5 agreement English) |
| **English Relevance** | 100 docs / 51 queries, real `all-MiniLM-L6-v2` | **Recall@5 `100.0%`** (`96.1%` R@1, `MRR 0.980`; held-out 15: `100%` R@1 & R@5) |
| **Multilingual Primary** | 108 docs / 34 Hindi, Hinglish & mixed queries (`multilingual-e5-small`) | **Recall@5 `100.0%`** (`MRR 0.936`, `nDCG@5 0.909`; offline cached eval `2,753–4,979 ms`) |
| **QA 121-Doc Comparison** | 121 mixed English/Hindi/Hinglish docs, 52 queries + 4 traps + 7 Ask AI checks | MiniLM: `76.9%` R@1 / `88.5%` R@5 / **`0/4` traps** (`19.0 ms` p50); E5-Small: `85.0%` R@1 / **`100.0%` R@5 Hindi/Hinglish** (`0.917` MRR); **Ask AI 7/7 passed** |
| **Unseen Held-Out Eval** | 22 new queries + 4 zero-result traps (`all-MiniLM-L6-v2` / `multilingual-e5-small` @ `0.81`) | MiniLM: **`72.7%` R@1 / `81.8%` R@5**, `MRR 0.773`, `0/4` traps; E5-Small: **`90.9%` R@5**, `MRR 0.841` |
| **Mixed-Domain Recovery Eval** | 28 mixed docs (Wikipedia/docs/jobs/shopping) / 24 queries, real `all-MiniLM-L6-v2` | **`100.0%` R@1 & R@5 (`MRR 1.000`)** vs `50.0%` R@1 (`MRR 0.663`) at `25%` partial embedding coverage |
| **Multi-Chunk Vault Migration** | Full 14-table schema (~2.33 chunks/doc, `600k` PBKDF2 + AES-GCM) | `1k`: enable `10.97 s` / warm p95 `24.5 ms`; **`5k` (91.9k rows)**: enable **`34.59 s`**, disable **`44.61 s`**, warm p95 **`104.1 ms`**; **`10k` (183.7k rows)**: enable `93.83 s`, warm p95 **`217.7 ms`** |
| **Synthetic Scale (100k)** | Synthetic single-vector `int8_q1` dataset (retrieval scalability only) | `25k`: `114.0 ms` p95 · `50k`: **`222.6 ms`** p95 · `100k`: **`300.2 ms`** p95 (`46.16 MB` vector cache) |

*Distinctions:* Controlled benchmark metrics validate this retrieval engine under test corpora and do not guarantee universal search accuracy across arbitrary websites. Multi-chunk storage scales with chunk vector count (~2.33x pages), whereas the 100k test evaluates single-vector documents. Security checks reflect an internal self-review rather than an independent third-party cryptographic audit.

---

## Browser Compatibility

| Browser | Verification Method | Status |
|---|---|---|
| **Chromium (`159`)** | Automated Playwright 7-spec E2E (lifecycle, Vault restart/recovery key/`.rwvault`, 500-chunk real ONNX offscreen recovery, offline MiniLM `0` external requests, zero-leak privacy sweep, `320–520 px` zero overflow) | **Fully Verified (Automated)** |
| **Microsoft Edge (`Edg/159`)** | Automated isolated profile verification ([benchmarks/cross-browser-verify.mjs](benchmarks/cross-browser-verify.mjs)) + `320–520 px` zero overflow/clipping | **Automated Verification Passed** |
| **Brave Browser (`159`)** | Automated isolated profile verification + `320–520 px` zero overflow/clipping | **Automated Verification Passed** |
| **Google Chrome (Desktop)** | Branded binary blocks headless CLI `--load-extension` (`Timeout waiting for serviceworker`) | **Manual Verification Required** |

See [docs/BROWSER_COMPATIBILITY.md](docs/BROWSER_COMPATIBILITY.md) for the manual verification checklist (toolbar pinning, `Alt+Shift+R`, `rw` omnibox).

---

## Installation & Local Development

### Install or Update Unpacked Beta ZIP (Preserving Existing Data)
1. Download the pre-release ZIP (`rewind-extension-0.7.2-chrome.zip`) and verify its SHA-256 checksum from [GitHub Releases](https://github.com/yatinkaushik/rewind/releases).
2. **Fresh install:** Extract it to a permanent folder and load via `chrome://extensions`, `edge://extensions`, or `brave://extensions` (**Developer mode -> Load unpacked**).
3. **Updating an existing unpacked install without losing IndexedDB data:** Do **not** click **Remove** on the extension card (removing wipes browser `IndexedDB`!). Instead, extract the new ZIP over the **same existing unpacked folder path**, click **Reload (`↻`)** on `chrome://extensions` / `brave://extensions` / `edge://extensions`, then open **Settings -> Warm Up Model** (or **Repair Semantic Index** to backfill any unembedded chunks while keeping all saved pages and conversations intact — detailed guide: [docs/INSTALLATION.md](docs/INSTALLATION.md)).

### Build & Test Locally from Source
Requires **Node.js 22+** (tested on `v24.14.0`) and **pnpm 10+**:
```bash
pnpm install --frozen-lockfile
pnpm typecheck     # Strict TypeScript check
pnpm test          # Vitest unit, integration, stress & adversarial security suites (92 tests)
pnpm build         # Build production MV3 extension (.output/chrome-mv3/)
pnpm test:e2e      # Playwright Chromium E2E, Vault E2E, 500-chunk ONNX recovery & offline MiniLM (7 specs)
pnpm audit --prod  # Production dependency vulnerability check
pnpm zip           # Build distributable extension ZIP (.output/rewind-extension-0.7.2-chrome.zip)
```

---

## Testing & Verification Summary

- **Vitest (`22/22` files, `92/92` passed):** Covers DOM capture & HTML entity normalization, privacy/AI-chat exclusions & cascading domain deletion, secret redaction, Unicode Devanagari tokenization + BM25 + RRF + quantization, query parsing, PDF extraction, smart clustering, sessions, page version diffs, knowledge graph, `.rwbackup`/`.rwvault` backups, boundary chunk sizes (`1..1000`) & checkpointed crash-recovery indexing invariants, Ask AI topic-switch/evidence grounding, concurrency/retry/quota/repair stress tests, Chrome `LanguageModel` contract/abort guards, and 12 adversarial Vault lock/race/canary suites.
- **Playwright Chromium E2E (`7/7` passed):** Covers onboarding-to-deletion lifecycle, Encrypted Vault lock/unlock/restart + 256-bit Recovery Key reset + `.rwvault` export/merge restore, real `Xenova/all-MiniLM-L6-v2` offline verification (`0` external requests), `>64`-chunk (`89`-chunk) repair + `500`-chunk real ONNX offscreen-termination recovery, multi-table IndexedDB privacy zero-leakage sweep (`ChatGPT`, `Claude`, `Gemini`, `Copilot`, `Perplexity`, banking, checkout, URL tokens), synthetic PDF `#page=` citation & corrupt PDF error, inline `FolderPlus` topic picker, Ask AI grounding/topic-switch/insufficient evidence, and `320–520 px` light/dark zero overflow.

---

## Known Limitations

- **Local Generative LLM Unverified:** Chrome Built-in AI (`window.LanguageModel`) reported unavailable (`hasLM: false`) across Chromium `159`, Chrome `158`, and Edge `159` on the test workstation; live Gemini Nano output remains unverified, and **Local Extractive Ask AI** remains the default.
- **Scanned PDF OCR:** Not implemented (`tesseract.js` + `tesseract-core` ~30.6 MB unpacked assets deferred); scanned/image-only PDFs are flagged cleanly (`isScannedLikely`).
- **Large Multi-Chunk Migration Ceiling:** Pre-optimization `25,000`-doc multi-chunk Vault migration (~459k DB rows) exceeded an 11-minute run window (`1k`/`5k`/`10k` completed cleanly).
- **Chrome Manual & Beta Validation:** Desktop branded Chrome unpacked installation, `Alt+Shift+R`, `rw` omnibox interaction, and multi-user beta feedback remain pending before `v1.0.0`.
- **Heuristic Privacy & Self-Review:** Privacy domain/element exclusions are heuristic, and Vault security reflects an internal self-review ([docs/VAULT_SECURITY_REVIEW.md](docs/VAULT_SECURITY_REVIEW.md)), not an external audit. Full list in [docs/KNOWN_LIMITATIONS.md](docs/KNOWN_LIMITATIONS.md).

---

## Roadmap & Documentation

- [Roadmap](docs/ROADMAP.md) · [Architecture](docs/ARCHITECTURE.md) · [Database Schema](docs/DATABASE.md) · [AI & Search](docs/AI_SEARCH.md) · [Benchmarks](docs/BENCHMARKS.md)
- [Vault Security](docs/VAULT_SECURITY.md) · [Vault Security Review](docs/VAULT_SECURITY_REVIEW.md) · [Vault Migration](docs/VAULT_MIGRATION.md) · [Vault Limitations](docs/VAULT_LIMITATIONS.md) · [Threat Model](docs/THREAT_MODEL.md)
- [Beta Testing Guide](docs/BETA_TESTING.md) · [Troubleshooting](docs/TROUBLESHOOTING.md) · [Changelog](CHANGELOG.md)

---

## Contributing, Security & Legal

- **Contributing:** See [CONTRIBUTING.md](CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
- **Security Reporting:** Report security/privacy bugs privately per [SECURITY.md](SECURITY.md).
- **Third-Party Notices & License:** Licensed under the [MIT License](LICENSE); bundled dependencies and model licenses are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

---

## Author

**Yatin Kaushik**
- GitHub: [@yatinkaushik](https://github.com/yatinkaushik)
- LinkedIn: [linkedin.com/in/yatin-kaushik](https://www.linkedin.com/in/yatin-kaushik/)

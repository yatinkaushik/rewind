# Rewind Launch Kit (`v0.7.0-rc`)

## Product Positioning
- **Name:** Rewind — Privacy-First, Local-First AI Browser Memory
- **Tagline:** Never lose anything you find online.
- **Zero Lock-In:** 100% local IndexedDB + ONNX WASM/WebGPU embeddings + optional client-side AES-GCM-256 Vault, zero mandatory account, zero mandatory API key, zero mandatory backend.

## Verified `v0.7.0-rc` Technical Highlights (Measured Facts)
- **Hardened Encrypted Memory Vault & `.rwvault` Backups:** AES-GCM-256 + PBKDF2-SHA256 (`600,000` iter) + HKDF-SHA256 subkeys, HMAC-blinded keyword lookup indexes, monotonic `lockEpoch` + UI `vaultEpoch` async race guards (`VSR-001`–`VSR-007`), `O(N)` resumable encryption (`10.97 s` @ 1k, `34.59 s` @ 5k, `93.83 s` @ 10k multi-chunk docs), and `.rwvault` authenticated backup round-trip (`1k` export `471.9 ms`, `5k` export `1.64 s`).
- **INT8 Scalar Vector Quantization & 100k Scale:** `int8_q1` cuts persisted vector storage by **~74%** with zero Recall@5 loss on both `all-MiniLM-L6-v2` (`100.0%` R@5) and `multilingual-e5-small` (`100.0%` R@5 primary / `90.9%` R@5 & `0.0%` false-positive rate on held-out queries). Warm hybrid search runs at `24.5 ms` p95 @ 1k / `104.1 ms` p95 @ 5k / `217.7 ms` p95 @ 10k encrypted multi-chunk docs, and `300.2 ms` p95 @ 100k single-vector synthetic docs (`46.16 MB` packed vector RAM).

## 60-Second Product Demo Script
1. **[0–10s] Hook & Problem:** "We visit hundreds of pages a week, and browser history only matches URLs and titles—never pricing, PDFs, or concepts inside the page."
2. **[10–25s] Local Semantic Search & Filters:** Open the Rewind Side Panel (`Alt+Shift+R`), search *"black winter apparel under 2000"* or Hindi/Hinglish (*"saste room office ke paas"*), highlight instant hybrid BM25 + INT8 cosine snippet matches + `type:pdf` page citations (`p. 3`).
3. **[25–40s] Privacy Engine & Zero Cloud Egress:** Show a banking/login tab automatically skipped in Timeline, open DevTools Network tab offline -> run semantic search cleanly with zero network requests.
4. **[40–52s] Context-Aware Ask AI:** Ask a follow-up (*"Compare that option with the second one"*), show grounded inline citations linking directly back to saved URLs and PDF pages.
5. **[52–60s] Encrypted Memory Vault:** Enable or click **Lock Vault** in Settings -> instant fail-closed lock screen hiding every memory preview and `.rwvault` AES-GCM backup export.

## LinkedIn Launch Post Draft
> I built **Rewind** — a privacy-first, local-first AI browser memory extension that helps you find anything you've read online using natural language search and grounded Q&A, without sending your browsing history to a server.
>
> Key engineering highlights from `v0.7.0-rc`:
> - **100% Local-First MV3 Architecture:** Local ONNX Runtime Web WASM SIMD inference (`Xenova/all-MiniLM-L6-v2` + optional `multilingual-e5-small`), bitmask BM25 + RRF hybrid fusion (`k=60`), running completely offline once cached.
> - **INT8 Quantization at 100k Scale:** Symmetric `int8_q1` vectors shrink persisted vector size by ~74% with zero top-5 recall loss, reaching `300.2 ms` p95 at 100k synthetic vectors (`46.16 MB` packed RAM).
> - **Encrypted Memory Vault:** Optional AES-GCM-256 at-rest encryption (`PBKDF2-SHA256` 600k + HKDF subkeys + HMAC-blinded keyword indexes), volatile RAM-only keys with lock-epoch race protection, and `.rwvault` encrypted backups.
> - **Full Consumer Workflow:** PDF.js page-cited indexing, `rw` omnibox search, smart topic clustering, page revisit diffs, local knowledge graph, and strict banking/email/auth privacy exclusions.
>
> Release candidate packaged & open for manual desktop Chrome/Edge/Brave beta testing!

## Resume-Ready Engineering Summary (Verified Metrics Only)
- **Rewind — Privacy-First Local AI Browser Memory (TypeScript, React, MV3, Dexie/IndexedDB, ONNX Runtime Web, Web Crypto)**
  - Architected an offline-capable Manifest V3 extension indexing webpages and PDFs locally via `all-MiniLM-L6-v2` (`24.1 ms` p50 query embed) and optional `multilingual-e5-small` (`100.0%` Hindi/Hinglish Recall@5, `90.9%` unseen held-out R@5, `0.0%` zero-result false positives) fused with bitmask BM25 RRF.
  - Engineered packed `int8_q1` vector quantization (~74% storage savings, 0% Recall@5 drop), scaling Chromium warm retrieval to `300.2 ms` p95 across `100,000` single-vector docs (`217.7 ms` p95 on `10,000` encrypted multi-chunk docs).
  - Implemented client-side Encrypted Memory Vault (`AES-GCM-256`, `PBKDF2-SHA256 600k`, `HKDF-SHA256`, HMAC-blinded indexes) with crash-safe `O(N)` migration (`34.59 s` / 91.9k rows @ 5k docs), `lockEpoch` async race guards, `.rwvault` backups, and `76/76` unit/integration/security tests + `3/3` Playwright E2E specs.

## Chrome Web Store Readiness Review (Pre-Submission)
- **Remotely Hosted Code Compliance:** Passed — all WASM/MJS binaries (`public/onnx/` `26.86 MB`, `public/pdf/pdf.worker.min.mjs` `1.33 MB`) are bundled locally; CSP is `'self' 'wasm-unsafe-eval'`; HF Hub downloads fetch immutable data weights/JSON tokenizers only (`useWasmCache = false`), never executable scripts.
- **Permission Justification Ready:** `storage` + `unlimitedStorage` (IndexedDB + model cache), `sidePanel` (primary UI), `offscreen` (ONNX WASM worker host), `tabs` (SPA route detection & explicit reopen), `alarms` (durable queue & inactivity lock), optional `history` (explicit user-triggered import only). No clipboard, cookie, or debugger permissions requested.
- **Release Blockers Before `v1.0.0` Public Store Upload:** Complete manual interactive desktop Chrome verification (`Alt+Shift+R`, toolbar pin, `rw` omnibox) and multi-user beta test feedback cycle ([docs/BETA_TESTING.md](BETA_TESTING.md)).

## Release Artifacts (`v0.7.0`)
- Unpacked build: `.output/chrome-mv3/` (`30.11 MB`, `background.js` `264.62 kB`)
- Beta ZIP package: `.output/rewind-extension-0.7.0-chrome.zip` (`7,591,635` bytes / `7.59 MB`)
- SHA-256: `8408CCDEC50A9EDF4C7D0F3C3EE503A3D2CFCAECCEB8D4E44619F76B859A4A64`

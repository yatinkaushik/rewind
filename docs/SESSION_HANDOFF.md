# Rewind — Session Handoff & Task Tracker

**Last Updated:** 2026-12-13 (Session 4 — `v0.4.0` Ready)  
**Branch:** `main`  
**Base Verified Release:** `0.3.0` (`7c035b3`)  
**Current Version:** `0.4.0`

## Session 4 Task Tracker

| Priority | Scope | Status | Verification |
| :--- | :--- | :--- | :--- |
| S4 P1 | Advanced conversational memory (follow-up/ordinal/`other` reference resolution, bounded history `8`, deduped sources, rename/delete UI, citation deletion integrity) | Completed & committed (`0bb265f`) | `typecheck`, `vitest` (46/46 incl. `conversational-ai.test.ts`), `build` passed |
| S4 P2 | Related memories & incremental local knowledge graph (`schema v4` `graphEdges`, entity/vector/collection/session edges, `<=8` per doc & `<=12k` total, Search UI drawer) | Completed & committed (`2b07ec6`) | `typecheck`, `vitest` (47/47 incl. `knowledge-graph.test.ts`), `build` passed |
| S4 P3 | Page version tracking & diff viewer (`schema v5` `documentVersions`, revisit hash-change capture, `computeTextDiff`, `maxVersionsPerDoc`, budget stats, cascade delete, backup compat) | Completed & committed (`627fc5f`) | `typecheck`, `vitest` (49/49 incl. `versions.test.ts`), `build` passed |
| S4 P4 | Large-scale performance evaluation (`benchmarks/run-scale-50k.mjs`, synthetic 10k / 25k / 50k docs in real Chromium IndexedDB) | Completed & verified | Warm `p95`: `191.2 ms` (10k), `324.6 ms` (25k), `543.6 ms` (50k); cluster `11.4–23.2 ms` p50 |
| S4 P5 | Scanned PDF OCR (`Tesseract.js`) evaluation / triage | Deferred intentionally | Documented in `docs/ROADMAP.md` & `docs/KNOWN_LIMITATIONS.md` (~15–30 MB traineddata + MV3 worker CSP) |
| S4 P6 | Encryption architecture (`docs/ENCRYPTED_VAULT_DESIGN.md`) | Completed & verified | Design spec covering PBKDF2/Argon2id, AES-GCM, HKDF-HMAC blind index, `v5->v6` migration, lock lifecycle |
| S4 Final | `v0.4.0` docs, final regression (`typecheck`, `vitest` 49/49, `playwright` 2/2, `audit` 0 vulns, `zip`), SHA-256 checksum | Completed & verified | `.output/rewind-extension-0.4.0-chrome.zip` (`7.57 MB`) |

## Packaging & Checksum (`v0.4.0`)
- Unpacked build: `.output/chrome-mv3/` (`30.01 MB`, `background.js` `194.08 kB`, `pdf/pdf.worker.min.mjs` `1.33 MB`)
- Beta ZIP: `.output/rewind-extension-0.4.0-chrome.zip` (`7.57 MB`)
- SHA-256: `eb0488c44c99f41b234dba7a6386d8a23d4a349b5c258483c6d92dd60d7f9bd5`

## Session 3 Task Tracker (`v0.3.0`)

| Phase | Scope | Status | Verification |
| :--- | :--- | :--- | :--- |
| S3 Phase 0 | Independent source audit (`docs/CODE_AUDIT.md`), deleted-memory message redaction, CSS-hidden DOM exclusion, settings sanitization | Completed & committed (`d169c51`) | `typecheck`, `vitest` (33/33), `build` passed |
| S3 Phase 1 | Multilingual semantic search (`Xenova/multilingual-e5-small` optional ~113 MB model, `query:`/`passage:` prefixes, strict model vector isolation, durable `reembed_document` migration) | Completed & committed (`067f4f0`) | `vitest` (35/35); real Chromium 108-doc/34-query eval: Hindi/Hinglish Hybrid R@5 `100.0%` (Held-out `100.0%`) |
| S3 Phase 2 | Intelligent search ranking & Hinglish/local-TZ date parsing (`exactPhrases`, entity hints, `softTimeWindow`, query-coverage RRF, calibrated confidence floors, `matchReasons` UI tags) | Completed & committed (`e071c52`) | `typecheck`, `vitest` (35/35), `build` passed; EN-25 R@1 `92% -> 96%`, E5 ML nDCG@5 `0.892` |
| S3 Phase 3 | PDF memory support (`pdfjs-dist` local legacy worker, local `.pdf` upload + cookieless public HTTP/S PDF fetch, page citations, scanned-PDF & password guards, cascading delete) | Completed & committed (`f599d21`) | `typecheck`, `vitest` (37/37 incl. `pdf.test.ts`), `build`, `audit` passed |
| S3 Phase 4 | Browser omnibox (`rw`) integration (debounced keyword suggestions, XML escaping, stale-sequence cancellation, safe HTTP URL guard, `?q=` sidepanel fallback) | Completed & committed (`f53b310`) | `typecheck`, `vitest` (39/39 incl. `omnibox.test.ts`), `build` passed; native address bar needs manual smoke test |
| S3 Phase 5 | Smart collections & incremental topic clustering (`schema v3` `collections`/`collectionItems`, incremental centroid updates, model-isolated clustering, merge/rename/search-inside UI) | Completed & committed (`b887d9c`) | `typecheck`, `vitest` (41/41 incl. `collections.test.ts`), `build` passed |
| S3 Phase 6 | Portable versioned backup & restore (`rewind-backup` v1, optional embeddings & chats, prototype-pollution/URL guards, import preview, merge/skip, background re-index queue) | Completed & committed (`fc0cab7`) | `typecheck`, `vitest` (43/43 incl. `backup.test.ts`), `build` passed |
| S3 Phase 7 | Browsing session reconstruction (temporal gap + domain/semantic continuity, human-readable labels, `Visits | Sessions` UI, selective multi-tab reopen confirmation) | Completed & committed (`eb8cd9a`) | `typecheck`, `vitest` (44/44 incl. `sessions.test.ts`), `build` passed |
| S3 Phase 8 & 14 | Responsive 320–500px UI checks, cross-browser E2E (Chromium/Edge/Brave), P2 deferral ADRs, docs, `v0.3.0` final regression & packaging | Completed & verified | `typecheck`, `vitest` (44/44), `playwright` (2/2), `audit` (0 vulns), `verify-cross-browser-and-ui.mjs`, `zip` (`7.57 MB`) passed |
| S3 Phase 9–13 | Optional P2 features (Local Generative LLM, Knowledge Graph, Page Versions, Encrypted Vault, 50k scale) | Deferred intentionally | Documented in `docs/ROADMAP.md` (`LanguageModel` unavailable/absent; Vault requires full encrypted-index ADR) |

## Packaging & Checksum (`v0.3.0`)
- Unpacked build: `.output/chrome-mv3/` (`29.99 MB`, `background.js` `183.23 kB`, `pdf/pdf.worker.min.mjs` `1.33 MB`)
- Beta ZIP: `.output/rewind-extension-0.3.0-chrome.zip` (`7.57 MB`)
- SHA-256: `f946789ee2997d22952598f06def24bcf85db608a3ae0ebfdaab6165d3b4e8e4`

## Session 2 Historical Task Tracker (`v0.2.0`)

| Phase | Scope | Status | Verification |
| :--- | :--- | :--- | :--- |
| Phase 0 | Baseline checks & deterministic queue clock (`nowFn`) | Completed & verified | 5 consecutive `pnpm test` runs (30/30 each) |
| Phase 1 | Real `Xenova/all-MiniLM-L6-v2` inference, restart & offline verification | Completed & verified | `real-inference.spec.ts` passed (`5,916 ms` init, offline verified) |
| Phase 2 | 100-doc / 62-query real-model relevance eval (primary, held-out, zero-result, Hindi/Hinglish) | Completed & verified | English Hybrid R@5 `100.0%` (`96.1%` R@1, `MRR 0.980`); Held-out `100.0%` |
| Phase 3 | Real Chromium WebGPU vs WASM benchmarks + 100/1k/10k Chromium IndexedDB scale | Completed & verified | WASM `24.1 ms` p50 query embed (`38.8 docs/s`); 10k retrieval p95 `127.4 ms` |
| Phase 4 | Security audit: origin-based sender auth, session Gemini key, `<all_urls>` WAR removal, `contenteditable`/hidden DOM exclusion, `isSafeHttpUrl` | Completed & verified | `security.test.ts` (7/7), `pnpm audit --prod` (0 vulns) |
| Phase 5 | Data integrity: citation scrubbing on delete, mid-flight delete cancellation, deterministic clock | Completed & verified | `db-and-search.test.ts` (5/5) |
| Phase 6 | Cross-browser automated E2E (Playwright Chromium, Edge, Brave) & Chrome policy check | Completed & verified | Chromium, Edge, Brave passed capture/exclusion/search; desktop Chrome requires manual Load Unpacked |
| Phase 7 | UI review (320–500px), stale search guard, model banner, bold formatting, real screenshots | Completed & verified | `overflowResults` true at 320/360/400/500px; screenshots in `docs/screenshots/` |
| Phase 8 | Bundle & resource optimization | Completed & verified | Unpacked `70.61 MB -> 27.98 MB` (-60.4%); ZIP `17.34 MB -> 6.97 MB` (-59.8%) |
| Phase 9 | Optional local generative AI probe | Evaluated & deferred | `LanguageModel.availability()` `unavailable` in Chromium / `absent` in Edge & Brave; extractive mode retained |
| Phase 10 | Final regression suite & packaging | Completed & verified | `typecheck`, `vitest` (33/33 x2), `playwright` (2/2), `zip`, `audit` all passed |
| Phase 11 | Beta release docs, SHA-256, troubleshooting, beta guide, issue templates, launch draft | Completed & verified | `.output/rewind-extension-0.2.0-chrome.zip` (`330fb340...`) |

## Packaging & Checksum
- Unpacked build: `.output/chrome-mv3/` (`27.98 MB`, `background.js` `154.09 kB`)
- Beta ZIP: `.output/rewind-extension-0.2.0-chrome.zip` (`6.97 MB`)
- SHA-256: `330fb340dde6da79832b9fc4491c86c123123ef9eeabb45b5bfa14af519cdb8e`

## Exact Continuation Commands
```bash
cd "d:\VS code\rewind"
pnpm install
pnpm typecheck
pnpm test
pnpm zip
pnpm exec playwright test
```

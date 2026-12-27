# Rewind Session Handoff (`v0.7.2-rc.1`)

**Version:** `v0.7.2-rc.1` (manifest/package version `0.7.2`; prior tags `v0.5.0`, `v0.6.0`, `v0.7.0`, `v0.7.0-rc.1`, `v0.7.1-rc.1` preserved untouched)
**Branch:** `main`
**Dexie Schema:** `v6` (no destructive migration; backward-compatible with `v0.7.0` / `v0.7.1` IndexedDB data)

## QA Investigation, Bug Fixes & Verification Summary (`v0.7.2-rc.1`)
- `[verified]` **Incremental Vector/BM25 Caching & Query Preemption (`src/search/vector.ts`, `src/search/bm25.ts`, `src/ai/embeddings.ts`, `src/entrypoints/background.ts`):** Added per-document vector matrix & keyword cache overlays (`upsertDocumentVectors`, `removeDocument`, `invalidateDocument`) plus query-lane preemption over queued passage batches, eliminating full-cache reload spikes (`~0.8–1.9 s` at 10k–25k docs) on captures/deletions.
- `[verified]` **Checkpointed Large-Doc Indexing & Invariant Enforcement (`src/db/queue.ts`, `src/db/repository.ts`, `tests/integration/embedding-deep.test.ts`):** Added stale-lock heartbeat (`touchLock`), incremental 16-chunk `saveBatch()` persistence, crash resume filtering already-embedded chunks, and decoded unlocked Vault chunk invariant checks (`1..1,000` chunk integration suite + live Playwright `500`-chunk real ONNX offscreen-termination recovery verified).
- `[verified]` **Search Precision & Unicode/Devanagari Support (`src/search/tokenizer.ts`, `src/capture/extractor.ts`, `src/search/rrf.ts`):** Added Unicode `\p{L}\p{N}\p{M}` tokenization with Devanagari stopwords, stripped Wikipedia/doc bibliography/reference containers, and filtered single-token coincidental lexical hits without semantic/phrase support (`0/4` zero-result false positives on `MiniLM`; `100.0%` R@5 on multilingual Hindi/Hinglish benchmarks with `E5-Small`).
- `[verified]` **Ask AI Grounding & Topic-Switch Protection (`src/ai/extractive-qa.ts`, `src/ai/conversation-context.ts`, `tests/unit/qa-search-and-ask.test.ts`):** Implemented IDF-weighted passage scoring, multi-sentence synthesis, distractor filtering, `insufficientEvidence` threshold gating, and short-query topic-switch detection (**7/7** verified Ask AI cases cleanly passing on both MiniLM and E5-Small).
- `[verified]` **UI & Layout Refinements (`src/components/SearchView.tsx`, `CollectionsView.tsx`, `TimelineView.tsx`, `SettingsView.tsx`):** Replaced persistent collection dropdowns on search cards with collapsible `FolderPlus` inline topic pickers and aligned Settings coverage metrics cleanly. Verified `0` horizontal overflow and `0` nav clipping across `320, 360, 400, 480, 520 px` in Light + Dark modes (Playwright screenshots inspected cleanly).
- `[verified]` **Comprehensive Browser Privacy, Vault, PDF & Cross-Browser E2E (`tests/e2e/qa-comprehensive.spec.ts`, `benchmarks/cross-browser-verify.mjs`):** Verified multi-table IndexedDB `0`-leakage across ChatGPT, Claude, Gemini, Copilot, Perplexity, banking, checkout, and URL query tokens; synthetic PDF `#page=2` citation + malformed PDF error; `rw` omnibox listener; 256-bit Recovery Key reset + `.rwvault` export/merge restore; and Microsoft Edge `Edg/159` + Brave `159` compatibility.

## Final `v0.7.2-rc.1` Verification Gates (Observed 2026-12-27)
- `pnpm typecheck`: `0` errors
- `pnpm test`: `22/22` files, `92/92` tests passed (`12.82 s`)
- `pnpm build`: `.output/chrome-mv3/` (`30.14 MB`, `background.js` `283.59 kB`)
- `pnpm test:e2e`: `7/7` Playwright Chromium specs passed (`2.8 m`, including `qa-comprehensive.spec.ts`, `beta-fixes.spec.ts`, `extension.spec.ts`, `real-inference.spec.ts`)
- Cross-Browser (`benchmarks/cross-browser-verify.mjs`): Edge `Edg/159` & Brave `159` passed all 5 API checks, `320–520 px` `0` overflow/clipping, and Onboarding + Vault lock/unlock; Google Chrome branded binary blocks `--load-extension` automation (`manual check required`)
- `pnpm audit --prod`: `No known vulnerabilities found`
- `pnpm zip`: `.output/rewind-extension-0.7.2-chrome.zip` (`7,600,678` bytes / `7.60 MB`), SHA-256 `6F432003C8447DDD2ED7D3F7298E7022DE34AF1F8B6F6DCCCBE14789AB31B142`

## Next Manual Verification Required Before Stable Release
1. Load/update unpacked in **Brave** (preserving existing IndexedDB: do NOT click Remove -> overwrite unpacked folder in place -> Reload `↻` -> verify Settings -> Warm Up Model / Repair Semantic Index -> confirm existing ~62 pages embed smoothly).
2. Load unpacked in desktop **Google Chrome**, verify `Alt+Shift+R` side-panel toggle and interactive `rw` omnibox suggestions.

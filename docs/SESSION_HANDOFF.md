# Rewind Session Handoff (`v0.7.1-rc.1`)

**Version:** `v0.7.1-rc.1` (manifest/package version `0.7.1`; `v0.7.0-rc.1` and `v0.7.0` tags preserved cleanly)
**Branch:** `main`
**Dexie Schema:** `v6` (no destructive migration; backward-compatible with `v0.7.0` IndexedDB data)

## Real-World Beta Bug Fix Status (`v0.7.1-rc.1`)
- `[verified]` **RW-001 — Semantic Indexing Stalls & Recovery:**
  - *Root Causes:* (1) `embedTextsViaOffscreen` (`src/entrypoints/background.ts`) sent all document chunks in one `OFFSCREEN_EMBED_TEXTS` message, exceeding `validateRuntimeRequest`'s `64`-text limit (`src/types/messages.ts`) on large pages (e.g. `93`-chunk Wikipedia pages) and failing jobs silently after 4 retries; (2) `queue.processAvailableJobs()` never retried `'failed'` jobs or backfilled unembedded chunks missing active job rows; (3) no indexing diagnostics or manual repair UI existed.
  - *Fixes:* Batched `embedTextsViaOffscreen` in `<= 16`-chunk IPC slices; added `drainEmbeddingQueue()`, `enqueueMissingEmbeddings()`, privacy-sanitized `getIndexingDiagnostics()` (`sanitizeDiagnosticError` strips URLs/hosts/quotes), auto-recovery on startup/warmup, and non-destructive **Repair Semantic Index** button (`REPAIR_SEMANTIC_INDEX`) in Settings & Search.
- `[verified]` **RW-003 — Private AI Conversation Capture & Domain Cleanup:**
  - *Fixes:* Added default exclusions for major private AI chat services (`chatgpt.com`, `chat.openai.com`, `claude.ai`, `gemini.google.com`, `bard.google.com`, `copilot.microsoft.com`, `perplexity.ai`, `poe.com`, `chat.deepseek.com`, `chat.mistral.ai`, `grok.com`, `character.ai`, `pi.ai`, `aistudio.google.com`, `notebooklm.google.com`, `console.anthropic.com`) + shared-host chat paths (`platform.openai.com/playground`, `github.com/copilot`, `huggingface.co/chat`, `bing.com/chat`, `x.com/i/grok`) while keeping public docs (`platform.openai.com/docs`, `docs.perplexity.ai`, `docs.anthropic.com`) capturable; added explicit user-confirmed cascading deletion (`countDomainDocuments`, `deleteDomainCascade`).
- `[verified]` **RW-004 — Synchronized Model & Indexing Status:**
  - *Fixes:* Added `OFFSCREEN_GET_STATUS` (`src/entrypoints/offscreen/main.ts`), cached `init()` status emission (`src/ai/embeddings.ts`), SW `syncModelStatusFromOffscreen()` + `broadcastModelStatus()` + `INDEXING_STATUS_BROADCAST`, and unified status strip in `SearchView` / `SettingsView` distinguishing readiness, backend (`WASM`), and chunk coverage.
- `[verified]` **RW-005 — Raw HTML Entity Cleanup:**
  - *Fixes:* Added `normalizeHtmlEntitiesToPlainText()` (`src/capture/text-normalizer.ts`) applied to `JobPosting` JSON-LD / meta descriptions & titles (`src/capture/extractor.ts`) and rendered snippets (`src/search/rrf.ts`), decoding double-encoded markup into clean text without HTML evaluation.
- `[verified]` **RW-006 — Side Panel Layout Clipping (`320–520 px`):**
  - *Fixes:* Responsive adaptive 5-tab nav (`flex-col` < `420px`, `flex-row` >= `420px`), `min-w-0` / `flex-wrap` headers & toolbars in `App.tsx`, `SearchView.tsx`, `AskAiView.tsx`, and `SettingsView.tsx`. Verified `scrollOverflow: 0` & `navClipped: false` across `320, 360, 400, 480, 520 px` in Playwright Chromium, Microsoft Edge `Edg/159`, and Brave `159`.
- `[verified]` **RW-002 — Search Ranking Calibration & Mixed-Domain Evaluation:**
  - *Root Causes:* Secondary metadata boosts (`recency` + `visit` + `category` = `~0.0064`) dwarfed RRF rank steps (`1/61 - 1/62 = 0.00026`), `kwScale` gave `~74%` weight to 1/4 generic term matches, and `semRrf` ignored cosine magnitude.
  - *Fixes:* Rebalanced metadata boosts to tie-breakers (`<= 0.0012`), added non-linear `kwScale` (`0.2 + 0.8 * coverage^1.4`), continuous `semConfSignal`, core-title coverage boost, and non-topical filler stopwords (`src/search/tokenizer.ts`, `src/search/rrf.ts`). Measured `100.0%` R@1 / `100.0%` R@3 / `100.0%` R@5 / `1.000` MRR on the 28-doc / 24-query real-ONNX mixed benchmark (`50.0%` R@1 at 25% stalled embedding coverage) and raised MiniLM held-out R@1 from `68.2% -> 72.7%` (`0.0%` FP rate).

## Final `v0.7.1-rc.1` Verification Gates (Observed 2026-12-24)
- `pnpm typecheck`: `0` errors
- `pnpm test`: `20/20` files, `84/84` tests passed (`7.79 s`)
- `pnpm build`: `.output/chrome-mv3/` (`30.13 MB`, `background.js` `276.33 kB`)
- `pnpm test:e2e`: `4/4` Playwright Chromium specs passed (`2.8 m`, including `beta-fixes.spec.ts` `89`-chunk real ONNX repair + offline MiniLM `0` external requests)
- Cross-Browser (`benchmarks/cross-browser-verify.mjs`): Edge `Edg/159` & Brave `159` passed all 5 API checks, `320–520 px` `0` overflow/clipping, and Onboarding + Vault lock/unlock; Google Chrome branded binary blocks `--load-extension` automation (`manual check required`)
- `pnpm audit --prod`: `No known vulnerabilities found`
- `pnpm zip`: `.output/rewind-extension-0.7.1-chrome.zip` (`7,597,780` bytes / `7.60 MB`), SHA-256 `3E57E962B7121B3E4DAFEE8BBD6BC2F27C95757B991B53E01FB34909C182FBE7`

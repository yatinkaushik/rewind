# Rewind — Independent Source Audit (Session 3, Phase 0)

**Baseline Audited:** `v0.2.0` (`e18eb1e`)  
**Scope:** Service worker, content script, offscreen document, Dexie repository, indexing queue, hybrid search, privacy engine, runtime messaging, Zustand store, cloud adapter, and build configuration.

## Findings & Resolutions

| ID | Severity | Component | Finding | Resolution / Status |
| :--- | :---: | :--- | :--- | :--- |
| **AUD-01** | **High** | `src/db/repository.ts` | `deleteDocumentCascade()` removed `citations[]` from `messages`, but left the deleted page's title, domain, and verbatim snippet inside `msg.content`. | **Fixed:** `deleteDocumentCascade()` now redacts `msg.content` when all cited sources are deleted, or removes lines referencing the deleted document's title/snippet when partial citations remain. Regression test added in `db-and-search.test.ts`. |
| **AUD-02** | **High** | `src/search/vector.ts`, `src/ai/embeddings.ts` | `VectorIndexCache` loaded all rows from `db.embeddings` without filtering by `model` ID, risking cross-model cosine comparisons if two models share 384 dimensions. Also `LocalEmbeddingEngine` did not dispose prior extractor pipelines on model switch. | **Deferred to Phase 1 (next milestone):** Model metadata tagging, strict model-filtered vector queries, pipeline disposal, and queue-based migration will be implemented together with multilingual embedding support. |
| **AUD-03** | **Medium** | `src/capture/extractor.ts` | Only inline `style="display:none"` / `visibility:hidden` and `[contenteditable]` were stripped; stylesheet-driven hidden classes (`.d-none`, `display: none`, `visibility: hidden`, `opacity: 0`) and `[role="textbox"]` editors were not stripped. | **Fixed:** Added `collectCssHiddenElementPaths()` using `doc.defaultView.getComputedStyle()` (safe pre-order clone mapping without mutating live DOM) plus `[role="textbox"]` removal. Regression test added in `security.test.ts`. |
| **AUD-04** | **Medium** | `src/entrypoints/background.ts` | `TOGGLE_SITE_RECORDING` returned raw `updated` `RewindSettings` instead of `sanitizeSettingsForUi()`, potentially returning `geminiApiKey` if local persistence was enabled. | **Fixed:** Updated `TOGGLE_SITE_RECORDING` to pass `sanitizeSettingsForUi(updated, Boolean(effectiveKey))`. |
| **AUD-05** | **Low** | `src/entrypoints/content.ts` | Pending debounce capture timer (`pendingTimer`) was not explicitly cleared on `pagehide`. | **Fixed:** Added `pagehide` listener clearing `pendingTimer`. |

## Remaining Risks Documented
- **Shadow DOM:** `querySelectorAll` does not pierce closed or open Shadow DOM boundaries, so private inputs inside custom web components are not read (safe for privacy) while legitimate text inside heavy Shadow DOM SPAs may be omitted.
- **Persistent API Key Option:** If a user explicitly enables persistent local Gemini API key storage instead of the default session-only `chrome.storage.session`, the key resides unencrypted in IndexedDB (protected by OS profile isolation / disk encryption).
- **Heuristics:** Default sensitive-domain exclusions cannot guarantee 100% coverage of unlisted private enterprise portals; users should add internal hostnames to the blocklist.

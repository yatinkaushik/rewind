# Rewind Technical Feasibility & Decisions

## Validated MV3 & Ecosystem Constraints
1. **WXT + Vite 8 + React 19 + Tailwind CSS v4**: Validated; builds all MV3 entrypoints (`background`, `content`, `offscreen`, `sidepanel`, `onboarding`, `options`) cleanly in ~1.2 s.
2. **Service Worker Bundle Isolation**: Separating `@huggingface/transformers` constants (`src/ai/constants.ts`) from the runtime pipeline (`src/ai/embeddings.ts`) reduced `background.js` from 72.32 MB to 150.5 kB.
3. **MV3 CSP & ONNX Runtime Web**: `@huggingface/transformers` v4.3.2 defaults to fetching `ort-wasm-simd-threaded.asyncify.*` from jsDelivr and wrapping `.mjs` in a `blob:` URL when `env.useWasmCache` is `true`. Rewind sets `env.useWasmCache = false`, disables multithreaded `SharedArrayBuffer` (`numThreads = 1`), and routes `wasmPaths` to locally bundled `public/onnx/` assets under `script-src 'self' 'wasm-unsafe-eval'`.
4. **IndexedDB Performance Optimization**:
   - Replaced `anyOf(queryTerms)` cursor spanning with parallel `IDBKeyRange.only()` lookups per term (`db.keywordIndex.where('term').equals(term)`).
   - Replaced full-table document reads during search with `db.documents.bulkGet(winningDocIds)` after BM25 + vector ranking (`O(top-K)` document reads).
5. **Runtime Message Security**: Discovered during E2E testing that `'__proto__' in obj` evaluates `true` on every plain JS object via `Object.prototype`; switched to `Object.hasOwn()` for prototype-pollution checks.

# Performance Benchmarks & Relevance Evaluation

## 1. Real Browser Local AI Inference (`benchmarks/run-real-browser-suite.mjs`)
Measured inside isolated Chromium (`HeadlessChrome/159.0.0.0`) running the production `.output/chrome-mv3` extension and `Xenova/all-MiniLM-L6-v2` (`q8`, 384-d):

| Metric | WASM SIMD (`--disable-gpu`) | WebGPU |
| :--- | :---: | :---: |
| **Cold download + model init** | 5,221 ms | 6,147 ms |
| **Cached model init (post-restart)** | 1,097 ms | 1,684 ms |
| **Single-query embedding (p50 / p95)** | **24.1 ms / 104.9 ms** | 181.3 ms / 785.0 ms |
| **Single-document embedding (p50)** | **47.2 ms** | 150.7 ms |
| **32-document batch throughput** | **824 ms (38.8 docs/s)** | 3,678 ms (8.7 docs/s) |

*Engineering takeaway:* Because `all-MiniLM-L6-v2` is a compact 22M-parameter encoder operating on short 16–256 token passages, WASM SIMD executes ~5x faster than WebGPU (which incurs shader dispatch and GPU buffer readback overhead). Rewind therefore selects `wasm` first with `webgpu` fallback.

## 2. Real Chromium IndexedDB Scale Benchmarks
Measured in isolated Chromium (`LevelDB` IndexedDB + `VectorIndexCache`, WebGPU embed path during suite run):

| Dataset Size | Embeddings Source | Ingest Time | Cold Retrieval | Warm Hybrid Retrieval (p50 / p95) | Warm E2E Search w/ WebGPU Embed (p50 / p95) | Storage / JS Heap |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: |
| **100 docs** | Real `all-MiniLM-L6-v2` | 245 ms | 5.7 ms | 2.0 / 4.7 ms | 97.0 / 115.3 ms | 26.64 MB / 18.35 MB |
| **1,000 docs** | Synthetic 384-d scale | 3,151 ms | 50.6 ms | 6.5 / 13.1 ms | 109.7 / 150.5 ms | 31.38 MB / 16.11 MB |
| **10,000 docs** | Synthetic 384-d scale | 50,304 ms | 364.7 ms | 45.0 / 127.4 ms | 155.5 / 172.0 ms | 74.44 MB / 35.09 MB |

## 3. Real-Model Search Relevance Evaluation (`benchmarks/real-corpus.ts`)
Measured across **100 documents** (9 categories) and **62 independently authored queries** (36 primary English, 15 held-out English, 5 zero-result queries, 6 Hindi/Hinglish queries) using real `Xenova/all-MiniLM-L6-v2` embeddings:

### English Overall (51 queries: 36 primary + 15 held-out)
| Mode | Recall@1 | Recall@5 | Recall@10 | Precision@5 | MRR | nDCG@10 |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| **Keyword Only (BM25)** | 90.2% | 94.1% | 94.1% | 0.200 | 0.913 | 0.918 |
| **Semantic Only (MiniLM)** | 98.0% | 100.0% | 100.0% | 0.212 | 0.987 | 0.987 |
| **Hybrid RRF (k=60)** | 96.1% | **100.0%** | **100.0%** | 0.216 | **0.980** | **0.980** |
| **Hybrid RRF (no recency)** | 96.1% | 100.0% | 100.0% | 0.216 | 0.980 | 0.981 |

- **Primary Split (36 queries):** Keyword R@5 `91.7%` (MRR `0.877`) -> Hybrid R@5 `100.0%` (MRR `0.972`).
- **Held-out Split (15 queries):** Hybrid R@1 `100.0%`, R@5 `100.0%`, MRR `1.000`, nDCG@10 `1.000`.
- **Multilingual Hindi/Hinglish (6 queries):** Keyword R@5 `50.0%` (MRR `0.500`), Semantic R@5 `33.3%` (MRR `0.350`), Hybrid R@5 `50.0%` / R@10 `66.7%` (MRR `0.435`). **Limitation:** `all-MiniLM-L6-v2` is English-trained and does not support pure Hindi semantic retrieval reliably.
- **Zero-Result Behavior (5 unrelated queries):** With initial `minScore: 0.12`, unrelated semantic similarities (`0.165–0.365`) returned 5–10 weak matches. Threshold was raised to `0.22` in `src/search/hybrid-search.ts` to curb weak false semantic matches.

## 4. Isolated Node.js Algorithm Benchmarks (`pnpm bench`)
Measured on Node `v24.14.0` + `fake-indexeddb/auto`:
- **Extraction (jsdom, 100 runs):** p50 `6.16 ms`, p95 `11.77 ms` | **Chunking:** p50 `0.32 ms`, p95 `0.59 ms`
- **100 / 1,000 / 10,000 docs (hybrid warm p95):** `9.36 ms` / `27.69 ms` / `102.83 ms`

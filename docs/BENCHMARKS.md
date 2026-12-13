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

## 2. Multilingual Real-Model Evaluation (`benchmarks/run-multilingual-eval.mjs`)
Measured in isolated Chromium WASM across **108 documents** and **34 multilingual queries** (24 primary + 10 held-out across Hindi Devanagari, Hinglish, Hindi->English, English->Hindi, and mixed queries), plus a **25-query English sample** non-regression check, after Session 3 Phase 2 ranking upgrades:

| Model (Chromium WASM) | Corpus / Mode | Recall@1 | Recall@5 | Recall@10 | MRR | nDCG@5 |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: |
| `all-MiniLM-L6-v2` (~22 MB) | ML 34 — Keyword BM25 | 47.1% | 50.0% | 50.0% | 0.485 | 0.449 |
| `all-MiniLM-L6-v2` (~22 MB) | ML 34 — Semantic Only | 52.9% | 64.7% | 67.6% | 0.580 | 0.516 |
| `all-MiniLM-L6-v2` (~22 MB) | ML 34 — **Hybrid + Ranking** | 58.8% | 70.6% | 70.6% | 0.637 | 0.583 |
| `all-MiniLM-L6-v2` (~22 MB) | ML Held-Out (10) Hybrid | 50.0% | 50.0% | 50.0% | 0.500 | 0.488 |
| `all-MiniLM-L6-v2` (~22 MB) | English 25 Sample Hybrid | **96.0%** | **100.0%** | **100.0%** | **0.980** | **0.947** |
| **`multilingual-e5-small`** (~113 MB) | ML 34 — Semantic Only (`query:`/`passage:`) | **91.2%** | 97.1% | **100.0%** | **0.945** | **0.924** |
| **`multilingual-e5-small`** (~113 MB) | ML 34 — **Hybrid + Ranking** | 82.4% | **100.0%** | **100.0%** | 0.900 | 0.892 |
| **`multilingual-e5-small`** (~113 MB) | ML Held-Out (10) Hybrid | 70.0% | **100.0%** | **100.0%** | 0.850 | 0.889 |
| **`multilingual-e5-small`** (~113 MB) | English 25 Sample Hybrid | 92.0% | **100.0%** | **100.0%** | 0.960 | 0.946 |

- **`multilingual-e5-small` WASM Performance:** 108-doc passage embed `5,506 ms`, average query embed `19.2 ms`, offline cached init + query inference (`context.setOffline(true)`): `3,021 ms`, 384-d vectors verified.
- **Why Hybrid improves Multilingual Recall@5 from `97.1% -> 100.0%`:** Cross-lingual identifiers & numbers (`50000`, `2BHK`, `Sony`, `Rajesh`) are caught by BM25 when semantic rank sits at #6–#10 (`0` top-5 misses across all 34 queries).

## 3. Real Chromium IndexedDB Scale Benchmarks (v0.2.0 Baseline)
Measured in isolated Chromium (`LevelDB` IndexedDB + `VectorIndexCache`, WebGPU embed path during suite run):

| Dataset Size | Embeddings Source | Ingest Time | Cold Retrieval | Warm Hybrid Retrieval (p50 / p95) | Warm E2E Search w/ WebGPU Embed (p50 / p95) | Storage / JS Heap |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: |
| **100 docs** | Real `all-MiniLM-L6-v2` | 245 ms | 5.7 ms | 2.0 / 4.7 ms | 97.0 / 115.3 ms | 26.64 MB / 18.35 MB |
| **1,000 docs** | Synthetic 384-d scale | 3,151 ms | 50.6 ms | 6.5 / 13.1 ms | 109.7 / 150.5 ms | 31.38 MB / 16.11 MB |
| **10,000 docs** | Synthetic 384-d scale | 50,304 ms | 364.7 ms | 45.0 / 127.4 ms | 155.5 / 172.0 ms | 74.44 MB / 35.09 MB |

- **Incremental Chromium Auto-Cluster & Scale Evaluation (Session 4, Synthetic 10k / 25k / 50k):**
  Measured cleanly inside isolated Chromium (`LevelDB` IndexedDB + `VectorIndexCache`, synthetic deterministic 384-d vectors, clearly distinct from real-model relevance metrics):

| Synthetic Docs | Cold Init + Search | Warm Retrieval (p50 / p95 / p99) | Incremental Cluster (p50 / p95) | Vector Cache / IDB / JS Heap |
| :--- | :---: | :---: | :---: | :---: |
| **10,000** | 479.6 ms | 107.7 / 191.2 / 219.9 ms | 23.2 / 32.0 ms | 14.65 / 36.20 / 31.15 MB |
| **25,000** | 891.1 ms | 244.8 / 324.6 / 358.0 ms | 15.0 / 15.4 ms | 36.62 / 42.81 / 52.64 MB |
| **50,000** | 1,644.3 ms | 406.6 / 543.6 / 588.8 ms | 11.4 / 14.7 ms | 73.24 / 92.70 / 97.06 MB |

*Scaling takeaway:* Exact float32 vector search + IDB BM25 comfortably stays below the `500 ms` warm `p95` target through **25,000 documents** (`324.6 ms` p95, `52.64 MB` heap), while `50,000` vectors cross `543.6 ms` `p95` — confirming ANN/int8 quantization is not justified below ~35k–45k vectors.

## 4. English 100-Doc / 62-Query Real-Model Relevance Evaluation (`benchmarks/real-corpus.ts`)
Measured across **100 documents** (9 categories) and **51 English queries** (36 primary + 15 held-out) using real `Xenova/all-MiniLM-L6-v2` embeddings:
- **Keyword Only (BM25):** R@1 `90.2%`, R@5 `94.1%`, MRR `0.913`, nDCG@10 `0.918`.
- **Semantic Only (`all-MiniLM-L6-v2`):** R@1 `98.0%`, R@5 `100.0%`, MRR `0.987`, nDCG@10 `0.987`.
- **Hybrid RRF (k=60):** R@1 `96.1%`, **R@5 `100.0%`**, MRR **`0.980`**, nDCG@10 **`0.980`** (Held-out 15 queries: `100.0%` R@1 & R@5, `MRR 1.000`).

## 5. Isolated Node.js Algorithm Benchmarks (`pnpm bench`)
Measured on Node `v24.14.0` + `fake-indexeddb/auto`:
- **Extraction (jsdom, 100 runs):** p50 `6.16 ms`, p95 `11.77 ms` | **Chunking:** p50 `0.32 ms`, p95 `0.59 ms`
- **100 / 1,000 / 10,000 docs (hybrid warm p95):** `9.36 ms` / `27.69 ms` / `102.83 ms`

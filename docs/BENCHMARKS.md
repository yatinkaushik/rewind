# Performance Benchmarks & Relevance Evaluation

All measurements below were captured directly on this Windows workstation (Node.js `v24.14.0`, `fake-indexeddb/auto`, deterministic 384-d `Float32Array` vectors) using `pnpm bench`.

## 1. Content Extraction & Chunking (`benchmarks/run-benchmarks.ts`)
- **DOM Extraction (100 runs, jsdom):** p50 = **6.16 ms**, p95 = **11.77 ms**
- **Token-Aware Chunking (100 runs):** p50 = **0.32 ms**, p95 = **0.59 ms**

## 2. Search & Storage Scaling (`benchmarks/run-benchmarks.ts`)

| Dataset Size | Ingest Time | Est. Storage | BM25 p50 / p95 | Semantic Warm p50 / p95 | Hybrid Warm p50 / p95 |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **100 docs** | 75 ms | 0.29 MB | 1.22 / 4.80 ms | 0.17 / 1.13 ms | 2.55 / 9.36 ms |
| **1,000 docs** | 610 ms | 2.89 MB | 10.42 / 21.52 ms | 2.16 / 2.96 ms | 17.00 / 27.69 ms |
| **10,000 docs** | 6,135 ms | 28.98 MB | 79.94 / 112.19 ms | 12.69 / 16.53 ms | 97.58 / 102.83 ms |

- Node heap used at end of 10,000-doc benchmark: **208.5 MB**.
- Note: Query embedding inference latency via ONNX Runtime Web WASM/WebGPU is additive to the retrieval times above; keyword BM25 results are available without waiting for embedding inference.
- Key optimizations applied after initial profiling:
  1. Replaced wide `anyOf(queryTerms)` cursor spanning with parallel `IDBKeyRange.only()` lookups (`where('term').equals(term)`).
  2. Replaced full-table `db.documents.toArray()` reads during search with `db.documents.bulkGet(winningDocIds)` (`O(top-K)` document reads).

## 3. Relevance Evaluation (`benchmarks/relevance-eval.ts`)
Measured across a 40-document synthetic corpus with 14 natural-language and vocabulary-mismatch queries using deterministic concept-projected 384-d embeddings:

| Retrieval Mode | Recall@5 | MRR | nDCG@5 |
| :--- | :---: | :---: | :---: |
| **Keyword Only (BM25)** | 78.6% | 0.786 | 0.786 |
| **Semantic Only (Cosine)** | 100.0% | 1.000 | 1.000 |
| **Hybrid RRF (k = 60)** | 100.0% | 1.000 | 1.000 |

*Note:* Relevance metrics above are measured on a synthetic evaluation corpus with concept-projected 384-d embeddings; real-world recall depends on `Xenova/all-MiniLM-L6-v2` semantic alignment.

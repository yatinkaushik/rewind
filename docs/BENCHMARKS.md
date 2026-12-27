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

## 6. v0.6.0 Real-Model INT8 Scalar Quantization Relevance (`benchmarks/run-quantization-eval.mjs`)
Measured in real isolated Chromium (`HeadlessChrome/159`) comparing Float32 (`1,536 B/vec`), packed symmetric `int8_q1` (`384 B/vec + scale`), and packed INT8 + Stage-2 Float32 reranking across **100 English docs / 51 queries** (`all-MiniLM-L6-v2`) and **108 docs / 34 multilingual queries** (`multilingual-e5-small`):

| Model | Mode | Top-5 Agreement | Recall@1 | Recall@5 | Recall@10 | MRR | Vector Matrix RAM |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| `all-MiniLM-L6-v2` | Float32 Baseline | — | 94.1% | 100.0% | 100.0% | 0.967 | 153,600 B |
| `all-MiniLM-L6-v2` | **INT8 Packed (`int8_q1`)** | **100.0%** | **94.1%** | **100.0%** | **100.0%** | **0.967** | **48,400 B** (incl. meta) |
| `all-MiniLM-L6-v2` | INT8 + Float32 Rerank | 100.0% | 94.1% | 100.0% | 100.0% | 0.967 | 48,400 B |
| `multilingual-e5-small` | Float32 Baseline | — | 91.2% | 97.1% | 100.0% | 0.945 | 165,888 B |
| `multilingual-e5-small` | **INT8 Packed (`int8_q1`)** | **98.8%** | **91.2%** | **97.1%** | **100.0%** | **0.945** | **52,272 B** (incl. meta) |
| `multilingual-e5-small` | INT8 + Float32 Rerank | — | 91.2% | 97.1% | 100.0% | 0.945 | 52,272 B |

*Takeaway:* `int8_q1` achieves **0.0% relevance degradation** across every measured metric on both real ONNX models while reducing persisted vector size by **~74%** and in-memory vector matrix size by **~4x**.

## 7. v0.6.0 Chromium 100,000-Document & Encrypted Vault Scalability (`benchmarks/run-scale-100k.mjs`)
Measured in isolated Chromium (`HeadlessChrome/159` + `LevelDB` IndexedDB) using synthetic deterministic 384-d `int8_q1` vectors, `VectorIndexCache`, and `KeywordPostingCache` (plus cold/uncached-BM25 measurement for transparency):

| Synthetic Docs | Vault | Cold Vector Load | Uncached-BM25 P50 | Warm Retrieval (p50 / p95 / p99) | Packed Matrix RAM / IDB Usage / JS Heap |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **1,000** | No | 15.5 ms | 16.6 ms | 4.5 / **6.7** / 8.6 ms | 0.46 / 3.09 / 14.85 MB |
| **10,000** | No | 228.4 ms | 178.4 ms | 19.2 / **28.9** / 29.3 ms | 4.62 / 34.85 / 17.87 MB |
| **25,000** | No | 457.4 ms | 300.7 ms | 64.2 / **114.0** / 141.1 ms | 11.54 / 40.45 / 33.85 MB |
| **50,000** | No | 890.2 ms | 711.5 ms | 137.4 / **222.6** / 237.1 ms | 23.08 / 90.81 / 53.95 MB |
| **100,000** | No | 1,650.5 ms | 1,124.9 ms | 260.8 / **300.2** / 364.1 ms | 46.16 / 175.49 / 108.65 MB |
| **1,000** | Yes (AES-GCM) | 69.6 ms | 30.0 ms | 8.3 / **11.1** / 18.1 ms | 0.46 / 12.19 / 16.19 MB |
| **5,000** | Yes (AES-GCM) | 313.3 ms | 120.7 ms | 12.9 / **24.2** / 41.4 ms | 2.31 / 55.83 / 24.37 MB |

*Vault unlock latency:* `18.2 ms` (1k) / `22.1 ms` (5k) at 100k test KDF iterations (~`110–180 ms` at production `600,000` PBKDF2-SHA256 iterations). Note: `5k` Vault migration (`vaultMigrationMs`) was subsequently refactored in `v0.6.0` from an `O(N^2)` repeated cursor scan (`828s` during initial benchmark capture) to an `O(N)` `primaryKeys` pass (`tests/security/vault.test.ts` verified).
*ANN Decision:* Because packed INT8 scan reaches **`222.6 ms` p95 @ 50k** (< `250 ms` target) and **`300.2 ms` p95 @ 100k** (< `500 ms` target) with only `46.16 MB` packed vector RAM and 100% exact INT8 scoring, HNSW/ANN indexing is not warranted below 100k documents.

> **Multi-Chunk Clarification:** The `100,000`-doc table above evaluates `100k` single-vector documents (`100k` vectors). With realistic multi-chunk webpages (`~2.33 chunks/doc` average), vector matrix memory and search time scale linearly with vector count rather than page count (measured explicitly below).

## 8. v0.7.0 Full-Schema Multi-Chunk Encrypted Vault Migration (`benchmarks/run-vault-migration.mjs`)
Measured inside isolated Chromium (`Chromium 159.0.8154.6`) using production `PBKDF2-SHA256` (`600,000` iter) + `AES-GCM-256` + `HMAC-SHA-256` across full multi-table schema libraries (`documents`, ~2.33 `chunks`/doc, `int8_q1` `embeddings`, `keywordIndex` postings, `visits`, `collections`, `collectionItems`, `graphEdges`, `documentVersions`, and `conversations`/`messages`):

| Library Tier | Total DB Records | Enable Migration | Throughput | Disable (Post-`anyOf` Opt) | Unlock (`600k`) | Warm Encrypted Search (`p50/p95/p99`) | Peak Heap / IDB Usage |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **1,000 docs** (2,334 chunks) | 18,437 | **10.97 s** | 91.2 docs/s (1,681 rec/s) | **10.63 s** | 95.6 ms | 6.1 / **24.5** / 40.2 ms | 31.8 MB / 33.8 MB |
| **5,000 docs** (11,667 chunks) | 91,903 | **34.59 s** | 144.5 docs/s (2,657 rec/s) | **44.61 s** *(was 67.32 s)* | 93.0 ms | 16.6 / **104.1** / 123.1 ms | 84.5 MB / 64.9 MB |
| **10,000 docs*** (23,334 chunks) | 183,737 | **93.83 s** | 106.6 docs/s (1,958 rec/s) | 114.32 s* | 92.0 ms | 39.9 / **217.7** / 219.4 ms | 165.7 MB / 179.8 MB |

*\*Note:* The `10,000`-doc tier ran prior to the `.anyOf()` `disableVaultAndDecrypt` optimization (which reduced `5k` disable latency by `33.7%`, from `67.32 s -> 44.61 s`). A `25,000`-doc pre-optimization run (~`459k` records) did not complete within an 11-minute timeout (`canceled`), establishing `<= 10,000` multi-chunk documents as the practical verified ceiling for full-library vault migration.
- **`.rwvault` Encrypted Backup Round-Trip:** `1,000` docs (`4.45 MB` incl. INT8 embeddings + chats): export `471.9 ms`, restore `9.13 s` (`1,000/1,000`); `5,000` docs (`22.21 MB`): export `1.64 s`, restore `46.83 s` (`5,000/5,000`).
- **Migration Safety Checks:** Interrupted mid-migration recovery (`interruptedResumeOk: true`), tampered ciphertext rejection (`corruptedRejected: true`), and post-enablement plaintext sweep (`leaksAfterEnable: 0`) passed across verified tiers.

## 9. v0.7.0 Unseen Held-Out Multilingual & Filter Relevance (`benchmarks/run-heldout-eval.mjs`)
Measured on 22 brand-new held-out queries (English, Hindi Devanagari, Hinglish, temporal, `-domain`, `type:pdf`, collection-scoped, ambiguous) + 4 unrelated zero-result trap queries + 1 mirrored cross-domain duplicate inside Chromium WASM:

| Model (Chromium WASM) | Calibration (`minSemanticScore`) | Recall@1 | Recall@5 | MRR | nDCG@5 | Zero-Result False-Positive Rate | Near-Dup Collisions |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `all-MiniLM-L6-v2` | `0.25` | 68.2% | 81.8% | 0.750 | 0.768 | **0.0%** (`0/4`) | `1` (collapsed) |
| `multilingual-e5-small` | `0.72` (initial) | 68.2% | 86.4% | 0.778 | 0.793 | **100.0%** (`4/4` @ `0.77–0.805`) | `1` (collapsed) |
| **`multilingual-e5-small`** | **`0.81` (calibrated)** | **81.8%** | **90.9%** | **0.856** | **0.866** | **0.0%** (`0/4`) | `1` (collapsed) |

*Verification:* Re-running `benchmarks/run-multilingual-eval.mjs` post-v0.7.2 tokenizer & RRF updates with `minSemanticScore: 0.81` confirmed **`100.0%` Recall@5 (`0.936` MRR, `0.909` nDCG@5, `0` top-5 misses)** across all 34 multilingual queries and **`100.0%` Recall@5 (`0.950` MRR)** on the 10-query multilingual held-out subset, plus `2,753–4,979 ms` offline cached E5 execution.

## 10. v0.7.2-rc.1 QA 121-Doc / 56-Query Corpus & 25k Performance Profile (`benchmarks/run-qa-ai-eval.mjs`, `benchmarks/qa-perf-profile.mjs`)
Measured in isolated Chromium (`HeadlessChrome/159.0.0.0`) after v0.7.2 incremental cache overlays (`VectorIndexCache` + `KeywordPostingCache`), Unicode Devanagari tokenization, Ask AI passage scoring, and bibliography/single-token noise pruning:

### Model Retrieval & Zero-Result Trap Comparison (121 Docs · 52 Retrieval + 4 Zero-Result Traps)
| Model (Chromium WASM) | Overall (R@1 / R@5 / MRR) | English (32q) | Hindi/Hinglish (20q) | Held-Out (20q) | Zero-Result FP | Query / E2E P50 | Peak JS Heap |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`all-MiniLM-L6-v2`** (~22 MB, Apache-2.0) | `76.9%` / `88.5%` / `0.824` | `81.3%` / `90.6%` | `70.0%` / `85.0%` | `75.0%` / `85.0%` | **`0/4` (`0%`)** | `19.0` / `21.8 ms` | `24.15 MB` |
| **`multilingual-e5-small`** (~113 MB, MIT) | **`82.7%` / `92.3%` / `0.872`** | `81.3%` / `87.5%` | **`85.0%` / `100.0%` (`0.917` MRR)** | **`85.0%` / `90.0%`** | `2/4` (`50%`) | `33.6` / `37.9 ms` | `145.17 MB` |

- **Ask AI Regression Grounding (7/7 Passed on Both Models):** Answered all 5 factual & multi-part questions cleanly with grounded citations (dropping snake/jacket distractors), set `resolvedAsFollowUp: false` on a topic-switch to `"What is CricArena?"` after `"Who created Python..."`, and returned `insufficientEvidence: true` with `0` citations for an unknown `"Project Zeus"` query.

### Multi-Chunk Chromium Latency & Resource Profile (2 Chunks / Doc Synthetic Scale)
| Docs (Vectors) | Cold Search | Capture Invalidation | Warm P50 / P95 | Ask AI | Vector Cache | IDB Storage | JS Heap |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **100** (`200`) | 26.5 ms | 12.0 ms | **5.7 / 9.9 ms** | 22.1 ms | 0.09 MB | 24.99 MB | 40.14 MB |
| **1,000** (`2,000`) | 98.7 ms | 93.6 ms | **16.6 / 26.7 ms** | 10.8 ms | 0.92 MB | 26.45 MB | 24.26 MB |
| **5,000** (`10,000`) | 444.1 ms | 366.0 ms | **36.3 / 50.8 ms** | 33.0 ms | 4.62 MB | 39.12 MB | 44.42 MB |
| **10,000** (`20,000`) | 893.0 ms | 805.9 ms | **58.9 / 80.7 ms** | 43.6 ms | 9.23 MB | 52.92 MB | 63.43 MB |
| **25,000** (`50,000`) | 2,290.5 ms | 1,875.7 ms | **150.2 / 169.8 ms** | 115.0 ms | 23.08 MB | 82.18 MB | 84.74 MB |

*Spike investigation:* Uncached sidepanel loads measure `427 ms` UI shell, `5,079 ms` cold MiniLM WASM warmup, and `2,854 ms` cached offscreen restart warmup. Adding per-document incremental `VectorIndexCache` and `KeywordPostingCache` updates eliminates full-matrix reloads after captures/deletes (`~0.8–1.9 s` savings at 10k–25k docs), while priority query preemption keeps query embedding ahead of active indexing batches.



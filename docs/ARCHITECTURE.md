# Rewind System Architecture

```mermaid
flowchart LR
  Web["Webpages (HTTP/HTTPS)"] -->|"Isolated Content Script"| Extract["Readability + Fallback Extractor"]
  Extract -->|"DOM Password/Auth Guard"| Msg["Validated Runtime Messaging"]
  Msg -->|"Service Worker"| Privacy["Privacy & URL Sanitizer"]
  Privacy -->|"Eligible"| Repo["Dexie IndexedDB Repository"]
  Repo -->|"Keyword Index"| BM25["BM25 Scorer"]
  Repo -->|"Queued Job"| Queue["Durable MV3 Queue"]
  Queue -->|"chrome.runtime.sendMessage"| Offscreen["Offscreen Document"]
  Offscreen -->|"Transformers.js + ONNX WASM/WebGPU"| Vec["384-d Embeddings"]
  Vec --> Repo
  UI["Side Panel / Onboarding / Options (React + Zustand)"] -->|"SEARCH_MEMORIES / ASK_AI"| Hybrid["Hybrid Search (RRF k=60)"]
  BM25 --> Hybrid
  Vec --> Hybrid
  Hybrid --> QA["Local Extractive QA / Optional Gemini Adapter"]
```

## Context Boundaries (Manifest V3)
1. **Content Script (`src/entrypoints/content.ts`)**: Runs in an isolated world on `http://*/*` and `https://*/*`. Checks consent & recording state before reading page DOM, detects password fields and auth/checkout forms, extracts main text via `@mozilla/readability` + structured fallback, and detects SPA navigation via `popstate`, `hashchange`, and `TAB_SPA_NAVIGATED`.
2. **Background Service Worker (`src/entrypoints/background.ts`)**: Stateless event coordinator (~150 kB bundle). Re-enforces all privacy rules, manages Dexie IndexedDB writes, runs the crash-recoverable indexing queue via `chrome.alarms`, routes hybrid search & Ask AI queries, and manages the offscreen document lifecycle.
3. **Offscreen Document (`src/entrypoints/offscreen/main.ts`)**: Persistent DOM context hosting `@huggingface/transformers` (`Xenova/all-MiniLM-L6-v2`) with locally bundled ONNX Runtime Web WASM/MJS binaries (`public/onnx/`) and `env.useWasmCache = false` to satisfy strict MV3 CSP.
4. **Extension UI (`sidepanel`, `onboarding`, `options`)**: React 19 + Tailwind CSS v4 + Zustand UI communicating strictly through `validateRuntimeRequest`-checked messages.

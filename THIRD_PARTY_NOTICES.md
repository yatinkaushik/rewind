# Third-Party Notices

Rewind (`MIT`) redistributes or dynamically loads open-source software libraries, WebAssembly runtimes, and machine learning models under permissive licenses. All bundled runtimes are hosted locally inside the extension package cleanly without loading remote executable JavaScript.

## Bundled Runtime Assets & Core Dependencies

| Package / Asset | Version | License | Role in Rewind |
|---|---|---|---|
| `@huggingface/transformers` | `4.3.2` | Apache-2.0 | Local browser tokenization & ONNX embedding inference pipeline |
| `onnxruntime-web` (bundled `ort-wasm-simd-threaded.asyncify.{wasm,mjs}`) | `1.31.0-dev.20260914-8d85527a0` | MIT | Local WebAssembly SIMD / WebGPU inference backend (`public/onnx/`) |
| `pdfjs-dist` (bundled `pdf.worker.min.mjs`) | `6.5.438` | Apache-2.0 | Local PDF parsing & page-numbered extraction (`public/pdf/`) |
| `@mozilla/readability` | `0.6.0` | Apache-2.0 | Article DOM extraction & boilerplate removal |
| `dexie` | `4.4.7` | Apache-2.0 | Typed IndexedDB schema, versioning, and transactions |
| `react` / `react-dom` | `19.3.1` | MIT | Extension Side Panel, Onboarding, and Options UI |
| `zustand` | `5.1.0` | MIT | Client UI state management with lock-epoch gating |
| `lucide-react` | `1.91.0` | ISC | Extension UI iconography |
| `tailwindcss` / `@tailwindcss/vite` | `4.1.x` | MIT | Extension UI styling (`build`-time CSS bundle) |
| `wxt` / `@wxt-dev/module-react` | `0.21.5` | MIT | Manifest V3 extension build & packaging framework |

## On-Demand Machine Learning Models (Fetched Only After User Action)

These weights are **not** bundled inside the extension ZIP; they are downloaded directly from Hugging Face Hub on explicit initialization/model selection and cached locally via the browser Cache API:

| Model Identifier | Base Upstream Model | License | Notes |
|---|---|---|---|
| `Xenova/all-MiniLM-L6-v2` | `sentence-transformers/all-MiniLM-L6-v2` | Apache-2.0 | Default English 384-d quantized ONNX encoder (~22 MB) |
| `Xenova/multilingual-e5-small` | `intfloat/multilingual-e5-small` | MIT | Optional 100+ language 384-d quantized ONNX encoder (~113 MB) |

Users remain subject to upstream model terms when fetching model files from Hugging Face Hub.

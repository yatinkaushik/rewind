# Beta Launch Draft & Demo Script (Not Published)

> **Note:** Draft only for manual review. Do not publish externally without explicit user action.

## LinkedIn Beta Announcement Draft

Built **Rewind (v0.2.0 Beta)** — a privacy-first, local-first AI browser memory extension.

Ordinary browser history only matches URLs and page titles. When you remember *what* you read (*"that black denim jacket under 2000 rupees"*, *"the internship offering a 50k stipend"*, or *"recovering unused virtual disk capacity"*) rather than the exact URL, standard history fails.

How Rewind works under the hood:
- **100% Local-First Storage:** Webpage text, chunks, BM25 inverted indexes, and 384-d embeddings live inside IndexedDB (Dexie.js).
- **Local Semantic AI:** Runs `Xenova/all-MiniLM-L6-v2` locally in a Manifest V3 offscreen document via ONNX Runtime Web WASM SIMD (`~24 ms` median query embedding, works completely offline after caching).
- **Hybrid Retrieval:** Combines BM25 keyword search + dense cosine similarity via Reciprocal Rank Fusion (`k = 60`) with natural-language date and domain parsing (`96.1%` Recall@1 / `100%` Recall@5 on a 100-doc English evaluation set).
- **Privacy by Default:** Consent-gated capture, automatic exclusion of banking/email/messaging/login/password pages & incognito windows, strict MV3 sender validation, and zero mandatory accounts or API keys.

Looking for beta testers on Chrome, Edge, and Brave! Link to repo & unpacked instructions in comments.

---

## 90-Second Demo Script
1. **0:00–0:15 (Onboarding):** Show the Onboarding tab explaining local IndexedDB storage, automatic sensitive-site exclusions, and one-click model initialization (`Xenova/all-MiniLM-L6-v2`).
2. **0:15–0:35 (Live Capture & Privacy):** Visit a technical doc and a product listing -> open Side Panel Timeline to show both captured. Visit a login page with a password field -> refresh Timeline to confirm it was skipped.
3. **0:35–0:55 (Semantic Search Offline):** Disconnect network / show offline badge, search *"inexpensive accommodation close to work"* -> show `Hybrid (Semantic + BM25)` matching *"Affordable rental rooms within commuting distance of the office"*.
4. **0:55–1:15 (Ask AI):** Ask *"What internship stipend did I see?"* -> show grounded `Local Extractive` summary with clickable `[1]` citation.
5. **1:15–1:30 (Controls & Deletion):** Pause recording, delete a memory, and show Settings storage budget, blocklist, and JSON export.

# Rewind Launch Kit (`v0.6.0`)

## Product Positioning
- **Name:** Rewind — Privacy-First, Local-First AI Browser Memory
- **Tagline:** Never lose anything you find online.
- **Zero Lock-In:** 100% local IndexedDB + WebGPU/WASM embeddings, zero mandatory account, zero mandatory API key, zero mandatory backend.

## Verified `v0.6.0` Technical Highlights (Measured Facts)
- **Encrypted Memory Vault (AES-GCM-256 + PBKDF2-SHA256 `600,000` iter):** Optional encryption at rest with domain-separated HKDF subkeys, HMAC-blinded keyword lookup indexes, volatile RAM-only keys (fail-closed lock on restart/SW sleep/inactivity), crash-safe resumable `v5 -> v6` migration, and portable `.rwvault` encrypted backups.
- **INT8 Scalar Vector Quantization + 100k Scale:** `int8_q1` cuts persisted vector storage by **~74%** (`384 B + scale` vs `1,536 B`) with **0.0% Recall@5 / MRR loss** measured on both `all-MiniLM-L6-v2` (51 queries, `100.0%` R@5) and `multilingual-e5-small` (34 Hindi/Hinglish/English queries, `97.1%` R@5 semantic). Warm hybrid retrieval runs at **`222.6 ms` p95 @ 50k docs** and **`300.2 ms` p95 @ 100k docs** in Chromium.
- **Complete Memory Workflow:** Privacy-aware capture, PDF page extraction & page citations, Chrome omnibox (`rw`), smart auto-collections, chronological browsing sessions, lightweight local knowledge graph, page change diffs, negative domain filters (`-domain.tld`), Ask AI (local extractive synthesis, capability-gated Chrome Built-in AI, optional opt-in Gemini BYOK).

## Launch Artifacts
- Unpacked build: `.output/chrome-mv3/` (`30.10 MB`)
- Zip package: `.output/rewind-extension-0.6.0-chrome.zip` (`7.59 MB`, `7,590,590` bytes)
- SHA-256: `CDAD43BB10BB5ABBFE557DFBAF7804B8F72A2D0893A9136D740F91408D296E9E`

## Install Steps for Beta Testers
1. Unzip `rewind-extension-0.6.0-chrome.zip` or use `.output/chrome-mv3`.
2. Open `chrome://extensions` (`edge://extensions` or `brave://extensions`).
3. Enable **Developer mode -> Load unpacked -> select folder**.
4. Complete Onboarding to grant consent, then press `Alt+Shift+R` or click the Rewind icon.

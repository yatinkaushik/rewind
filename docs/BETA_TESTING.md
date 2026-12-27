# Beta Tester Guide & Feedback Protocol (`v0.7.2-rc.1`)

Thank you for testing **Rewind v0.7.2-rc.1**! Rewind is a privacy-first, local-first AI browser memory extension. All captured webpages, semantic embeddings, collections, and optional encrypted vault data live strictly inside your local browser profile.

## Quick Start Checklist
1. Install Rewind following [INSTALLATION.md](INSTALLATION.md).
2. Complete **Onboarding**:
   - Choose **Start fresh** or **Import last 30 days** (optional `history` permission imports URLs/titles/timestamps locally).
   - Optionally initialize **`Xenova/all-MiniLM-L6-v2`** (~23 MB) or **`Xenova/multilingual-e5-small`** (~113 MB for Hindi/Hinglish/100+ languages).
   - Review privacy exclusions and grant recording consent.
3. Try these workflows over 2–3 days:
   - **Capture & Semantic Search:** Visit docs, shopping items, rentals, or job listings, wait ~2 seconds, and search using natural paraphrases (or `-domain.tld` / `type:pdf` / `"exact phrase"` / `"last week"`).
   - **Offline Inference:** Switch your OS Wi-Fi off after model initialization and confirm semantic search & Ask AI (Local Extractive) work with zero network traffic.
   - **Privacy Exclusions:** Visit your bank, email, or a login page (`<input type="password">`) and confirm nothing is saved in **Timeline**.
   - **Encrypted Vault & `.rwvault` Backup:** Enable Vault in **Settings**, copy your 256-bit Recovery Key, lock & unlock, restart your browser (confirm Rewind fails closed while locked), and test exporting/previewing a `.rwvault` encrypted backup.
   - **Chrome Manual Checks Needed:** Verify `Alt+Shift+R`, native toolbar pin, and `rw <query>` omnibox suggestions interactively in desktop Google Chrome.

## Structured Beta Tester Feedback Questionnaire
When sharing feedback (please omit personal URLs, screenshots of private tabs, and API keys):

1. **Browser & OS:** (e.g., Chrome 158 on Windows 11, Brave on macOS Sonoma, Edge on Ubuntu)
2. **Library Size:** Approximate memory count & PDFs imported (`<100`, `100–1k`, `1k–10k`)
3. **Onboarding & Model Setup (1–5):** Were permissions, model download size, and exclusions clear?
4. **Search Relevance (1–5):** Share 2 examples where Rewind nailed a fuzzy query AND 1–2 queries where expected pages ranked poorly or returned unexpected noise.
5. **Vault UX & Latency:** Did Vault unlock (`PBKDF2 600k`) or inactivity auto-lock interrupt any workflow unexpectedly?
6. **Side Panel Width / Accessibility:** Any truncation, clipped buttons, contrast issues, or keyboard focus dead-ends at default side-panel width?
7. **Defects / Regressions:** Exact steps to reproduce, extension console errors (if any), and expected behavior.

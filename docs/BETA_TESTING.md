# Beta Tester Guide (v0.2.0)

Thank you for testing **Rewind v0.2.0**! Rewind is a local-first AI browser memory extension—your browsing history and page content stay inside your browser's IndexedDB.

## Quick Start
1. Download or build `.output/chrome-mv3` (see [INSTALLATION.md](INSTALLATION.md)).
2. Load unpacked in Chrome, Edge, or Brave (`Developer mode -> Load unpacked`).
3. Complete the Onboarding tab:
   - Choose **Start fresh** or **Import last 30 days** (optional `history` permission; imports URLs/titles/timestamps only).
   - Click **Initialize Local Model Now** to download & cache `Xenova/all-MiniLM-L6-v2` (~23 MB).
   - Confirm recording consent and click **Enable Rewind & Start**.

## What to Test
1. **Everyday Capture:** Browse documentation, articles, shopping products, and job listings; verify they appear in **Timeline** within ~2 seconds.
2. **Low-Keyword Semantic Search:** Search using paraphrases (e.g., *"inexpensive room near office"* or *"black outerwear under 2000"*) and check **Hybrid (Semantic + BM25)** results.
3. **Offline Mode:** Disconnect from the internet after model initialization and confirm semantic search still works offline.
4. **Privacy Exclusions:** Visit your webmail or a login page (`<input type="password">`) and confirm it does **not** appear in Timeline.
5. **Ask AI:** Try **Local Extractive** mode for grounded citations, and optionally test **Cloud Gemini** with your own key (session-only by default).
6. **Controls & Deletion:** Test global Pause/Resume, per-site pause, domain blocklist, JSON export (confirm API key is absent), and deleting a memory.

## Reporting Issues
Please open a bug report using [the bug report template](../.github/ISSUE_TEMPLATE/bug_report.md) without sharing private URLs or API keys.

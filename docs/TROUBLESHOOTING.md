# Troubleshooting Guide

## 1. Semantic Model Shows "Keyword mode active" or Fails to Download
- **Cause:** First-time initialization downloads quantized `Xenova/all-MiniLM-L6-v2` weights (~23 MB) from Hugging Face Hub. If you are offline, behind a strict corporate proxy blocking `huggingface.co`, or have not initialized the model yet, Rewind safely falls back to BM25 keyword retrieval.
- **Fix:** Ensure `huggingface.co` is reachable, open **Settings** (or Onboarding), and click **Initialize / Warm Up Local Embedding Model**. Once cached in Browser Cache API, semantic search works completely offline.

## 2. Side Panel Shortcut (`Alt+Shift+R`) Does Not Open
- **Cause:** Another extension or OS utility may already bind `Alt+Shift+R`.
- **Fix:** Open `chrome://extensions/shortcuts` (or `edge://extensions/shortcuts` / `brave://extensions/shortcuts`) and assign a custom shortcut for **Rewind — Local AI Browser Memory**. You can also click the Rewind toolbar icon directly.

## 3. A Page Was Not Captured in Timeline
- **Checklist:**
  - Verify the header pill says **Recording** (green) and not **Paused**.
  - Verify onboarding has been completed.
  - Incognito/InPrivate windows and browser internal pages (`chrome://`, `edge://`, `brave://`, `file://`) are never captured.
  - Pages with `<input type="password">`, checkout/auth URLs, or domains matching default sensitive exclusions (banking, email, messaging) or your blocklist are intentionally skipped.
  - For SPAs, wait ~1.5–2 seconds after route transition for the DOM to settle.

## 4. Chrome Desktop Blocks `--load-extension` in Automation
- **Cause:** Modern branded Google Chrome builds disable CLI `--load-extension` loading.
- **Fix:** Load `.output/chrome-mv3` manually via `chrome://extensions` -> enable **Developer mode** -> **Load unpacked**.

## 5. Resetting Storage or Clearing Corrupted State
- Open **Settings -> Data & History -> Delete All Memories or Reset Extension**.
- Use **Delete Memories** to wipe indexed pages while keeping settings, or **Full Reset** to restore factory defaults.

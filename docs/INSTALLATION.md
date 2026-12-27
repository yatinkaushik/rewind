# Installation Guide (Unpacked Beta & Source Build)

## Supported Browsers
| Browser | Installation Method | Notes |
|---|---|---|
| **Google Chrome** | `chrome://extensions` (Load unpacked) | Automated CLI `--load-extension` is disabled in branded Chrome; load unpacked manually via Developer mode. |
| **Microsoft Edge** | `edge://extensions` (Load unpacked) | Verified in automated Edge `159` Playwright tests (onboarding, Vault, Search, 320px UI). |
| **Brave Browser** | `brave://extensions` (Load unpacked) | Verified in automated Brave Chromium tests (onboarding, Vault, Search, 320px UI). |

## Option A — Install Prebuilt Beta ZIP (Non-Technical Beta Testers)
1. Download `rewind-extension-0.7.2-chrome.zip` and verify its SHA-256 checksum (published in `CHANGELOG.md` / release notes).
2. Extract the ZIP to a permanent local folder (for example, `C:\Extensions\rewind\` or `~/Extensions/rewind/`) — do **not** delete this folder after loading, or Chrome will unload the extension.
3. Open your browser's extension page (`chrome://extensions`, `edge://extensions`, or `brave://extensions`).
4. Toggle **Developer mode** ON.
5. Click **Load unpacked** and select the extracted folder (containing `manifest.json`).
6. Complete the **Onboarding** tab that opens automatically, then pin **Rewind** in the toolbar (`Alt+Shift+R` opens the Side Panel).

## Updating an Existing Unpacked Installation Without Losing IndexedDB Data
> **Important:** Clicking **Remove** on `chrome://extensions` / `brave://extensions` / `edge://extensions` permanently deletes the extension's `IndexedDB` browsing database and model cache!

1. Before upgrading (optional safety step), open **Rewind -> Settings -> Export Encrypted** (`.rwvault`) or **Export JSON** to keep a portable backup.
2. Extract `rewind-extension-0.7.2-chrome.zip` directly over the **exact same unpacked folder path** you previously loaded (replacing the old files in place keeps your extension ID and origin `chrome-extension://<id>/` identical — or if running from source `.output/chrome-mv3/`, simply rebuild in place with `pnpm build`).
3. Open `brave://extensions`, `chrome://extensions`, or `edge://extensions` and click **Reload** (`↻`) on the **Rewind** card.
4. Open the Rewind Side Panel, open **Settings**, and click **Warm Up Model** or **Repair Semantic Index** to backfill any unembedded chunks from earlier captures without losing saved pages, visits, or chats.
5. If previous captures included domains you no longer wish to keep (for example, `chatgpt.com` captured prior to `v0.7.1`), open **Settings -> Privacy & Exclusions**, click the **Trash** icon beside that domain in Blocked Domains, inspect the count, and confirm deletion.

## Option B — Build from Source
Requires **Node.js 22+** and **pnpm 10+**:
```bash
pnpm install
pnpm typecheck
pnpm test
pnpm build
pnpm zip
```
- Unpacked build directory: `.output/chrome-mv3/`
- Packable ZIP archive: `.output/rewind-extension-0.7.2-chrome.zip`

## Troubleshooting
- **Side panel does not record pages:** Ensure you completed Onboarding and toggled **Recording** ON. Remember Rewind intentionally skips incognito tabs, `chrome://`/`edge://` pages, password fields, checkout/auth pages, and default sensitive domains (banking/email/messaging).
- **Local model takes a few seconds on first search:** On first use, `Xenova/all-MiniLM-L6-v2` (~23 MB) downloads directly from Hugging Face and caches inside your browser's Cache Storage. Subsequent sessions and offline searches reuse the cached model with zero network requests.
- **Forgot Encrypted Vault password:** Enter your 256-bit Recovery Key on the Lock screen to reset the password. If both password and recovery key are lost, encrypted memories cannot be recovered; use **Factory Reset** on the Lock screen to wipe encrypted storage and start fresh.

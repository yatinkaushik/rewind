# Browser Compatibility Matrix

| Browser | Test Scope | Service Worker | Side Panel API | Offscreen & Capture | Privacy Exclusions | Status |
| :--- | :--- | :---: | :---: | :---: | :---: | :--- |
| **Playwright Chromium (v159)** | Full automated E2E + Real `all-MiniLM-L6-v2` WASM & WebGPU + Offline Cache + Restart recovery + 320–500px UI | Verified | API present; `sidepanel.html` surface tested | Verified | Verified | **Fully Verified** |
| **Microsoft Edge (`Edg/159`)** | Isolated profile E2E (`scripts/verify-cross-browser-and-ui.mjs`): onboarding, capture, `/login` exclusion, search | Verified | API present; `sidepanel.html` surface tested | Verified | Verified | **Automated Capture & Search Verified** |
| **Brave Browser** | Isolated profile E2E (`scripts/verify-cross-browser-and-ui.mjs`): onboarding, capture, `/login` exclusion, search | Verified | API present; `sidepanel.html` surface tested | Verified | Verified | **Automated Capture & Search Verified** |
| **Google Chrome (Desktop)** | Installed on host; CLI `--load-extension` blocked by branded Chrome policy (`Timeout waiting for serviceworker`) | Requires manual load | Requires manual check | Requires manual check | Requires manual check | **Manual Verification Required** |

## What Automated Tests Do vs. Do Not Cover
- **Covered automatically:** Extension installation, service worker startup, onboarding consent gating, content capture, SPA route tracking, password/sensitive-path exclusions, real local embedding inference, offline search, memory deletion, and browser restart recovery.
- **Requires manual verification:** Opening the native browser side panel frame via the toolbar icon or `Alt+Shift+R`, optional `history` permission prompt dialog, and loading unpacked in branded Google Chrome via `chrome://extensions`.

## Manual Verification Checklist
1. Open `chrome://extensions`, `edge://extensions`, or `brave://extensions`, enable **Developer mode**, click **Load unpacked**, and select `.output/chrome-mv3`.
2. Complete the Onboarding tab, then click the toolbar icon or press `Alt+Shift+R` to verify the native side panel opens.
3. Visit an eligible article and a login page; confirm only the article appears in **Timeline**.
4. Test **Settings -> Import History** to verify the optional `history` permission prompt works cleanly.

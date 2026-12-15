# Browser Compatibility Matrix

| Browser | Test Scope | Service Worker | Side Panel API | Offscreen & Capture | Privacy Exclusions | Status |
| :--- | :--- | :---: | :---: | :---: | :---: | :--- |
| **Playwright Chromium (v159)** | Full 3-spec automated E2E: lifecycle, Encrypted Vault lock/unlock/restart, real `MiniLM` WASM + offline verify (`pnpm test:e2e`) | Verified | API present; `sidepanel.html` surface tested | Verified | Verified | **Fully Verified** |
| **Microsoft Edge (`Edg/159`)** | Isolated profile E2E (`benchmarks/cross-browser-verify.mjs`): SW, APIs, onboarding, Vault enable/lock/unlock, `320px` overflow=0 (`v0.6.0`); prior capture/exclusions verified | Verified | API present; `sidepanel.html` surface tested | Verified | Verified | **Automated Verification Passed** |
| **Brave Browser** | Isolated profile E2E (`benchmarks/cross-browser-verify.mjs`): SW, APIs, onboarding, Vault enable/lock/unlock, `320px` overflow=0 (`v0.6.0`); prior capture/exclusions verified | Verified | API present; `sidepanel.html` surface tested | Verified | Verified | **Automated Verification Passed** |
| **Google Chrome (Desktop)** | Installed on host; CLI `--load-extension` disabled by branded Chrome (`Timeout waiting for serviceworker`) | Requires manual load | Requires manual check | Requires manual check | Requires manual check | **Manual Verification Required** |

## What Automated Tests Do vs. Do Not Cover
- **Covered automatically:** Extension installation, service worker startup, onboarding consent gating, content capture, SPA route tracking, password/sensitive-path/hidden-DOM exclusions, real local MiniLM + multilingual-e5-small inference, offline search, PDF extraction & page citations, omnibox suggestion generation & XML escaping, collections & auto clustering, portable backup & restore, session reconstruction, memory deletion, and browser restart recovery.
- **Requires manual verification:** Opening the native browser side panel frame via the toolbar icon or `Alt+Shift+R`, typing `rw <query>` in the native address bar omnibox, optional `history` permission prompt dialog, and loading unpacked in branded Google Chrome via `chrome://extensions`.

## Manual Verification Checklist
1. Open `chrome://extensions`, `edge://extensions`, or `brave://extensions`, enable **Developer mode**, click **Load unpacked**, and select `.output/chrome-mv3`.
2. Complete the Onboarding tab, then click the toolbar icon or press `Alt+Shift+R` to verify the native side panel opens.
3. Visit an eligible article and a login page; confirm only the article appears in **Timeline** and **Timeline -> Sessions**.
4. Type `rw` followed by space/Tab in the address bar and enter a query to confirm omnibox suggestions and safe tab navigation work cleanly.
5. Open **Search -> PDF icon**, upload a sample `.pdf`, and confirm page-level citations (`p. N`) appear in Search & Ask AI.
6. Test **Settings -> Import History**, **Backup & Restore**, and switching between `all-MiniLM-L6-v2` and `multilingual-e5-small`.

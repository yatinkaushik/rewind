# Browser Compatibility Matrix (`v0.7.0-rc`)

| Browser | Test Scope | Service Worker | Side Panel API | Offscreen & Capture | Privacy Exclusions | Status |
| :--- | :--- | :---: | :---: | :---: | :---: | :--- |
| **Playwright Chromium (`v159`)** | Full 3-spec automated E2E (`pnpm test:e2e`): lifecycle, Vault lock/unlock/restart, real `MiniLM` WASM + offline verify; UI audit across `320/360/400/500 px`, Tab focus & lock privacy (`ui-audit-screenshots.mjs`) | Verified | API present; `sidepanel.html` verified `320–500 px` | Verified | Verified | **Fully Verified** |
| **Microsoft Edge (`Edg/159.0.0.0`)** | Isolated profile E2E (`benchmarks/cross-browser-verify.mjs` on `v0.7.0` build): SW, APIs, onboarding, Vault enable/lock/unlock, `320px` overflow=0; prior capture/exclusions verified | Verified | API present; `sidepanel.html` verified `320 px` | Verified | Verified | **Automated Verification Passed** |
| **Brave Browser (`Chromium 159`)** | Isolated profile E2E (`benchmarks/cross-browser-verify.mjs` on `v0.7.0` build): SW, APIs, onboarding, Vault enable/lock/unlock, `320px` overflow=0; prior capture/exclusions verified | Verified | API present; `sidepanel.html` verified `320 px` | Verified | Verified | **Automated Verification Passed** |
| **Google Chrome (`Chrome/158` Desktop)** | Installed on host; headless/CLI `--load-extension` blocked by branded Chrome (`Timeout waiting for serviceworker`); `LanguageModel` API probed (`hasLM: false`) | Requires manual load | Requires manual check | Requires manual check | Requires manual check | **Manual Verification Required** |

## What Automated Tests Do vs. Do Not Cover
- **Covered automatically:** Extension installation, service worker startup, onboarding consent gating, content capture, SPA route tracking, password/sensitive-path/hidden-DOM exclusions, real local MiniLM + multilingual-e5-small inference, offline search, PDF extraction & page citations, omnibox suggestion logic & XML escaping, collections & auto clustering, `.rwbackup` & `.rwvault` export/restore, session reconstruction, memory deletion, adversarial Vault lock races, and browser restart recovery.
- **Requires manual verification:** Opening the native browser side panel frame via the toolbar icon or `Alt+Shift+R`, typing `rw <query>` in the native address bar omnibox, optional `history` permission prompt dialog, and loading `.output/chrome-mv3/` unpacked in branded Google Chrome via `chrome://extensions`.

## Manual Verification Checklist
1. Open `chrome://extensions`, `edge://extensions`, or `brave://extensions`, enable **Developer mode**, click **Load unpacked**, and select `.output/chrome-mv3`.
2. Complete the Onboarding tab, then click the toolbar icon or press `Alt+Shift+R` to verify the native side panel opens cleanly.
3. Visit an eligible article and a login page; confirm only the article appears in **Timeline** and **Timeline -> Sessions**.
4. Type `rw` followed by space/Tab in the address bar and enter a query to confirm omnibox suggestions and safe tab navigation work cleanly.
5. Open **Search -> PDF icon**, upload a sample `.pdf`, and confirm page-level citations (`p. N`) appear in Search & Ask AI.
6. Test **Settings -> Encrypted Memory Vault** setup, recovery key copy, browser restart unlock, `.rwvault` encrypted backup export/restore, and switching between `all-MiniLM-L6-v2` and `multilingual-e5-small`.

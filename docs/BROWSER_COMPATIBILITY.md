# Browser Compatibility Matrix

| Browser | Test Method | Service Worker | Side Panel API | Offscreen API | Status |
| :--- | :--- | :---: | :---: | :---: | :--- |
| **Playwright Chromium (v159)** | Automated isolated profile E2E (`tests/e2e/extension.spec.ts`) + cross-browser check | Verified | Verified (`chrome.sidePanel` present) | Verified (`chrome.offscreen` present; `Xenova/all-MiniLM-L6-v2` reached 50% download in 60s check) | **Verified** |
| **Microsoft Edge** | Automated isolated profile load (`msedge.exe`) | Verified | Verified (`chrome.sidePanel` present) | Verified (`chrome.offscreen` present) | **Load & APIs Verified** |
| **Brave Browser** | Automated isolated profile load (`brave.exe`) | Verified | Verified (`chrome.sidePanel` present) | Verified (`chrome.offscreen` present) | **Load & APIs Verified** |
| **Google Chrome (branded desktop)** | Installed on host; not tested via `--load-extension` in headless automation | Expected compatible | Expected compatible | Expected compatible | **Manual Verification Recommended** |

## Manual Verification Checklist (Chrome / Edge / Brave)
1. Load `.output/chrome-mv3` via **Load unpacked** in `chrome://extensions`, `edge://extensions`, or `brave://extensions`.
2. Verify the Onboarding tab opens automatically on install.
3. Complete onboarding, click the toolbar icon (or `Alt+Shift+R`) to confirm the native browser side panel opens.
4. Visit an eligible article and confirm it appears in **Timeline**; visit a login page or `mail.google.com` and confirm it is excluded.
5. Open **Settings** -> **Initialize / Warm Up Local Embedding Model** and confirm status reaches `Ready (Xenova/all-MiniLM-L6-v2)`.

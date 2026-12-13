# Installation Guide (Unpacked & Beta ZIP)

## Build from Source
```bash
pnpm install
pnpm build
```
The built Manifest V3 extension is generated at `.output/chrome-mv3/`.
To create a distributable ZIP archive:
```bash
pnpm zip
```

## Loading the Unpacked Extension

### Google Chrome
1. Open `chrome://extensions`
2. Enable **Developer mode** (top right)
3. Click **Load unpacked**
4. Select `d:\VS code\rewind\.output\chrome-mv3` (or your repo's `.output/chrome-mv3` folder)
5. Complete the Onboarding tab that opens automatically to grant recording consent.

### Microsoft Edge
1. Open `edge://extensions`
2. Enable **Developer mode** (left sidebar)
3. Click **Load unpacked**
4. Select `.output/chrome-mv3`
5. Pin Rewind from the toolbar extensions menu (`Alt+Shift+R` or click icon to open the Side Panel).

### Brave
1. Open `brave://extensions`
2. Enable **Developer mode** (top right)
3. Click **Load unpacked**
4. Select `.output/chrome-mv3`
5. Complete Onboarding and click the Rewind toolbar icon to open the Side Panel.

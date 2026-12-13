# Development Guide

## Stack
- **Framework:** WXT (`0.21.5`), Manifest V3, TypeScript strict mode
- **UI:** React 19, Tailwind CSS v4 (`@tailwindcss/vite`), Lucide Icons, Zustand
- **Storage & Extraction:** Dexie.js (`4.4.7`), `@mozilla/readability` (`0.6.0`)
- **Local AI:** `@huggingface/transformers` (`4.3.2`), ONNX Runtime Web
- **Testing:** Vitest (`3.2.7`), `fake-indexeddb`, `jsdom`, Playwright (`1.66.0`)

## Commands
```bash
pnpm install        # Installs deps, syncs ONNX assets to public/onnx/, runs wxt prepare
pnpm dev            # Starts WXT dev server
pnpm build          # Syncs ONNX assets + builds .output/chrome-mv3
pnpm zip            # Packages .output/rewind-extension-*.zip
pnpm typecheck      # Runs tsc --noEmit
pnpm test           # Runs unit, integration, and security tests
pnpm test:e2e       # Runs Playwright MV3 extension E2E test
pnpm bench          # Runs performance scale & relevance evaluation scripts
```

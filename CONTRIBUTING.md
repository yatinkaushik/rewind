# Contributing to Rewind

Thank you for contributing to Rewind!

## Prerequisites
- Node.js 22+ (tested on Node v24.14.0)
- `pnpm` 10+
- Chrome, Edge, or Brave (for manual extension loading)

## Local Setup
```bash
pnpm install
pnpm typecheck
pnpm test
pnpm build
```

## Running Tests & Benchmarks
- Unit, integration, and security tests: `pnpm test`
- End-to-end extension tests (Playwright + isolated Chromium profile): `pnpm test:e2e`
- Performance & relevance benchmarks: `pnpm bench`

## Engineering Guidelines
- Keep TypeScript strict mode passing (`pnpm typecheck`).
- Preserve conservative privacy exclusions; never capture incognito, password fields, or sensitive domains.
- Never commit API keys, secrets, or personal browser data.
- Add unit, integration, or security tests alongside new features or bug fixes.

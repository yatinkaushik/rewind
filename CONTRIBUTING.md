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
- Adversarial vault security suite: `pnpm test tests/security`
- Reliability & stress suite: `pnpm test tests/integration/stress-reliability.test.ts`
- End-to-end extension tests (Playwright + isolated Chromium profile): `pnpm test:e2e`
- Cross-browser Edge/Brave check: `node benchmarks/cross-browser-verify.mjs`
- Multi-chunk encrypted migration benchmark: `node benchmarks/run-vault-migration.mjs`
- Held-out multilingual/filter search evaluation: `node benchmarks/run-heldout-eval.mjs`

## Engineering Guidelines
- Keep TypeScript strict mode passing (`pnpm typecheck`).
- Preserve conservative privacy exclusions; never capture incognito, password fields, hidden elements, or sensitive domains.
- Preserve Vault fail-closed guarantees (`lockEpoch`, `vaultEpoch`, `assertReadable()`, volatile RAM keys).
- Never commit API keys, secrets, or personal browser data.
- Add unit, integration, or adversarial security tests alongside bug fixes or new capabilities.

# Rewind Privacy Architecture

Rewind is engineered as a **local-first, privacy-by-default** browser memory extension.

## 1. Consent Before Collection
- Content capture is **disabled** upon installation until the user explicitly completes onboarding and grants recording consent (`onboardingCompleted && recordingConsentGranted && recordingEnabled`).
- Visiting webpages before completing onboarding stores nothing.

## 2. What Rewind Captures
When recording is active on an eligible `http://` or `https://` page, Rewind extracts:
- Normalized & sanitized URL (credentials, hash fragments, tracking params like `utm_*`/`fbclid`/`gclid`, and auth/token/session query parameters stripped)
- Canonical URL, domain, title, meta description, language, inferred category
- Main meaningful visible text (via Mozilla Readability + structured fallback, capped at 80,000 characters with truncation metadata)
- Visit timestamps (`firstVisitedAt`, `lastVisitedAt`, `visitCount`) and SHA-256 content hash

## 3. What Rewind Never Captures
- Password fields (`input[type="password"]`, `autocomplete="current-password|new-password|one-time-code"`)
- Form input values, `contenteditable` fields, keystrokes, cookies, `localStorage`, `sessionStorage`, or session tokens
- Hidden DOM elements (`hidden`, `aria-hidden`, `.sr-only`, `display:none`, `visibility:hidden`)
- Page screenshots
- Incognito / private browsing tabs (enforced in both content script and `sender.tab?.incognito` check)
- Browser internal URLs (`chrome://`, `edge://`, `brave://`, `about:`, `file://`, `chrome-extension://`)

## 4. Conservative Sensitive-Site Exclusions
Rewind checks every page in both the content script and background service worker:
- **Default sensitive domains:** Major banks, payment processors, crypto exchanges, webmail providers, private messaging apps, password managers, SSO/identity providers, government/tax portals, and cloud consoles.
- **Host & path heuristics:** Subdomains/paths containing `bank`, `netbanking`, `webmail`, `login`, `signin`, `oauth`, `2fa`, `checkout`, `payment`, `billing`, `messages`, `inbox`.
- **User blocklist & per-site toggles:** Users can block any domain permanently or pause recording on the current domain.
- **Visible-text defense-in-depth redaction:** `redactSensitiveVisibleText()` scrubs accidental AWS keys, GitHub/Stripe/Google keys, private key PEM blocks, Bearer JWTs, SSNs, and Luhn-valid card numbers before persistence.

*Disclosure:* Automatic detection is conservative and prefers skipping ambiguous pages over collecting them, but no heuristic guarantees 100% exclusion of every sensitive website. Users should block sensitive internal domains explicitly.

## 5. Local AI vs Optional Cloud AI & Vault Protection
- **Default:** Keyword indexing (BM25), chunking, and 384-dimensional embeddings (`Xenova/all-MiniLM-L6-v2` or optional `Xenova/multilingual-e5-small`) run locally inside the browser's offscreen document using local bundled ONNX WASM/WebGPU runtimes.
- **History Import:** Optional `history` permission imports only URLs, titles, and timestamps (`metadata_only`). Rewind never revisits historical URLs in the background.
- **Optional Encrypted Memory Vault (`v0.6.0+`):** Protects stored documents, visits, chunks, INT8 embeddings, HMAC-blinded keyword indexes, collections, graph edges, page versions, blocked domains, conversations, and persisted settings with AES-GCM-256 (PBKDF2-SHA256 `600,000` iterations). While locked or migrating, background capture and search fail closed. See [VAULT_LIMITATIONS.md](VAULT_LIMITATIONS.md) for residual metadata disclosures.
- **Optional Cloud AI (Gemini):** Disabled by default. Requires explicit user opt-in and a user-provided API key. Transmits only the user's question and up to 5 bounded sanitized memory excerpts. Keys default to `chrome.storage.session` (or AES-GCM encrypted settings when Vault is enabled and the user opts into persistent storage) and are excluded from backups, exports, and logs.

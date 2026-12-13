# Rewind — Product Requirements Document (PRD)

**Tagline:** Never lose anything you find online.

## 1. Product Vision
Rewind is a privacy-first, local-first AI browser memory extension that enables everyday desktop browser users to retrieve previously visited webpages through natural language search and grounded conversational AI. Unlike standard browser history—which indexes only URLs and page titles—Rewind captures and indexes meaningful page contents locally inside the user's browser.

## 2. Target Audience & Supported Platforms
- **Audience:** Everyday desktop browser users (researchers, students, job seekers, engineers, shoppers).
- **Target Browsers:** Google Chrome, Microsoft Edge, and Brave (Chromium Manifest V3 with Side Panel support).
- **Distribution:** Unpacked extension and packaged ZIP archive for beta testers and GitHub portfolio.

## 3. Core Product Principles
1. **Local-First & Zero Backend:** All webpage text, embeddings, keyword indexes, and conversation history stay in the browser's IndexedDB. No account, no mandatory API key, and no telemetry server.
2. **Privacy by Default:** Sensitive domains (banking, email, private messaging, healthcare, government auth, password managers) and sensitive page states (login/checkout forms, password inputs, incognito windows) are excluded automatically. Recording never starts until onboarding consent is explicitly granted.
3. **Resilient Hybrid Retrieval:** Combines BM25 keyword search (for exact identifiers, prices, SKUs, and names) with local dense vector semantic search (384-d embeddings via `Xenova/all-MiniLM-L6-v2` / Transformers.js) fused via Reciprocal Rank Fusion (`k = 60`), plus natural language temporal/domain/category query parsing.
4. **Grounded Conversational AI:** Answers questions strictly from retrieved memories with clickable citations to original stored URLs. Provides a zero-API-key local extractive synthesis mode by default, plus an explicit opt-in Gemini API adapter using a user-supplied key.

## 4. Functional Scope

### Included in Scope
- **Onboarding:** Privacy & permission explanation, optional browser history metadata import (no automatic revisiting/scraping of old URLs), local AI model status explanation, explicit recording consent.
- **Content Capture & Privacy Engine:** Readability + structured fallback extraction for articles, docs, blogs, product pages, job listings, and SPAs; URL sanitization (credential & tracking/auth query param stripping); sensitive domain & page detection; content hashing & deduplication; visit tracking.
- **IndexedDB Storage & Durable Queue:** Dexie.js versioned schema with Documents, Visits, Chunks, Embeddings, Keyword Index, Indexing Jobs, Categories, Conversations, Messages, Settings, Blocked Domains, and Schema Metadata; crash-recoverable MV3 job queue with backoff, concurrency bounds, and cascading deletion.
- **Side Panel Interface:** Search (NL query + filters + snippets + keyboard nav), Ask AI (local extractive + optional Gemini cloud mode, grounded citations, follow-ups), Timeline (chronological date-grouped memories, domain/category filters, delete/reopen), Settings (recording pause/resume, per-site controls, domain blocklist, history import, retention/budget limits, model status, cloud AI opt-in, JSON export, reset).

### Explicitly Out of Scope
- Form autofill, autonomous browsing, shopping price comparison bots, page screenshots, keystroke monitoring, cloud sync, or Chrome Web Store publication during this session.

## 5. Non-Functional Targets
- **Capacity:** 10,000 indexed pages target (50,000 stretch).
- **Latency:** Warm hybrid search p95 < 500 ms.
- **Relevance:** Recall@5 >= 85% on documented synthetic evaluation suite.
- **Security:** Strict MV3 CSP, untrusted HTML/text isolation, prompt-injection defense, validated runtime messages, no secret persistence in logs/exports.

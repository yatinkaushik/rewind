# Database & Indexing Infrastructure

Rewind uses **IndexedDB** via **Dexie.js** (`rewind-memory-db`, current schema version `2`).

## Tables & Indexes
- `documents`: `id, url, domain, category, lastVisitedAt, firstVisitedAt, updatedAt, contentHash, indexingStatus, source`
- `visits`: `++id, documentId, domain, visitedAt, [documentId+visitedAt]`
- `chunks`: `id, documentId, chunkIndex, [documentId+chunkIndex]`
- `embeddings`: `chunkId, documentId, model, createdAt` (384-d L2-normalized `Float32Array` stored as `ArrayBuffer`)
- `keywordIndex`: `[term+documentId], term, documentId` (inverted postings storing `tf`, `titleTf`, `docLength`)
- `indexingJobs`: `id, documentId, status, nextRunAt, [status+nextRunAt], updatedAt`
- `categories`, `blockedDomains`, `conversations`, `messages`, `settings`, `schemaMeta`

## Transactional & Lifecycle Guarantees
- **Deduplication:** Repeated visits to an unchanged `contentHash` append a `VisitRecord` and increment `visitCount` without recreating chunks, keyword postings, or embedding jobs.
- **Content Updates:** Changed `contentHash` (or upgrading a `history_import` stub) atomically deletes stale chunks/embeddings/postings, re-indexes keywords immediately, and queues a new embedding job.
- **Cascading Deletion:** `deleteDocumentCascade()` removes the document and all associated visits, chunks, embeddings, keyword postings, and indexing jobs in one read-write transaction.
- **MV3 Queue Recovery:** `DurableIndexingQueue` recovers jobs left in `processing` past `staleLockMs` (45 s) after service worker termination, applies exponential backoff up to 4 attempts, enforces `maxQueueDepth` backpressure, and cancels work if the source document is deleted mid-flight.
- **Retention & Budget:** Configurable defaults (90 days retention, 500 MB budget) prune expired or oldest memories periodically via `chrome.alarms`.

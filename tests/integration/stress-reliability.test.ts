import { beforeEach, describe, expect, it, vi } from 'vitest';
import { boundConversationHistory } from '@/ai/conversation-context';
import { parseAndPreviewBackup, restorePortableBackup, type PortableBackupPayload } from '@/db/backup';
import { DurableIndexingQueue } from '@/db/queue';
import { RewindRepository } from '@/db/repository';
import { DEFAULT_SETTINGS, RewindDatabase } from '@/db/schema';
import { KeywordPostingCache } from '@/search/bm25';
import { executeHybridSearch } from '@/search/hybrid-search';
import { syncAutoCollections } from '@/search/clustering';
import { getRelatedMemories } from '@/search/knowledge-graph';
import { VectorIndexCache } from '@/search/vector';
import { useRewindStore } from '@/state/useRewindStore';
import type { ChatMessageRecord } from '@/types/domain';
import type { SearchResponsePayload } from '@/types/messages';

async function makeStressRepo(label: string) {
  const db = new RewindDatabase(
    `rewind_stress_${label}_${Date.now()}_${Math.random().toString(36).slice(2)}`,
  );
  const repo = new RewindRepository(db);
  await repo.init();
  return { db, repo };
}

function fakeNormalizedVec(seed: number, dims = 384): Float32Array {
  const out = new Float32Array(dims);
  let norm = 0;
  for (let i = 0; i < dims; i++) {
    const v = Math.cos(seed * 7.13 + i * 0.11);
    out[i] = v;
    norm += v * v;
  }
  const inv = 1 / Math.sqrt(norm || 1);
  for (let i = 0; i < dims; i++) out[i] = (out[i] ?? 0) * inv;
  return out;
}

describe('Session 6 P0.3 Reliability, Concurrency & Failure Recovery Suite', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('serializes concurrent multi-tab captures of the same URL without losing visitCount increments', async () => {
    const { db, repo } = await makeStressRepo('concurrent_tabs');
    const url = 'https://docs.example.com/react-concurrency';

    const results = await Promise.all(
      Array.from({ length: 8 }, (_, idx) =>
        repo.upsertCapturedPage({
          normalizedUrl: url,
          domain: 'docs.example.com',
          title: 'React Concurrent Features Guide',
          description: 'Transitions and Suspense documentation',
          text: 'React concurrent rendering lets urgent state updates interrupt transitions smoothly.',
          originalCharCount: 84,
          isTruncated: false,
          visitedAt: 100_000 + idx * 100,
        }),
      ),
    );

    const docIds = new Set(results.map((r) => r.documentId));
    expect(docIds.size).toBe(1);
    const docId = [...docIds][0]!;
    const doc = await db.documents.get(docId);
    expect(doc?.visitCount).toBe(8);
    expect(await db.visits.where('documentId').equals(docId).count()).toBe(8);
    await db.delete();
  });

  it('tracks rapid SPA content updates cleanly and prunes documentVersions past maxVersionsPerDoc', async () => {
    const { db, repo } = await makeStressRepo('version_pruning');
    await repo.updateSettings({ maxVersionsPerDoc: 3 });

    const url = 'https://spa.example.dev/release-notes';
    let docId = '';
    for (let v = 1; v <= 7; v++) {
      const res = await repo.upsertCapturedPage({
        normalizedUrl: url,
        domain: 'spa.example.dev',
        title: `Release Notes v${v}`,
        description: `Changelog v${v}`,
        text: `Version ${v} introduces feature_${v} and resolves issue #${100 + v}.`,
        originalCharCount: 70,
        isTruncated: false,
        visitedAt: 10_000 + v * 1_000,
      });
      docId = res.documentId;
    }

    const history = await repo.getDocumentVersions(docId);
    expect(history.versions).toHaveLength(3);
    // Oldest kept snapshots should be the latest 3 prior versions (v4, v5, v6)
    expect(history.versions[0]?.title).toContain('v6');
    expect(history.versions[0]?.diffFromPreviousOrCurrent.added.length).toBeGreaterThan(0);
    await db.delete();
  });

  it('handles offscreen/model failures with deterministic exponential backoff & recovers stuck processing jobs after SW restart', async () => {
    const { db, repo } = await makeStressRepo('queue_backoff_sw');
    let virtualNow = 1_000_000;
    let callCount = 0;

    const up = await repo.upsertCapturedPage({
      normalizedUrl: 'https://example.org/recovery-test',
      domain: 'example.org',
      title: 'Resilient Systems Architecture',
      description: 'Backoff and retry queues',
      text: 'Durable indexing queues survive browser suspension and service worker restarts cleanly.',
      originalCharCount: 88,
      isTruncated: false,
      visitedAt: virtualNow,
    });

    const queue = new DurableIndexingQueue(
      db,
      repo,
      async () => {
        callCount++;
        if (callCount <= 2) {
          throw new Error('Transient offscreen WASM abort');
        }
        return { model: 'Xenova/all-MiniLM-L6-v2', vectors: [fakeNormalizedVec(4)] };
      },
      { concurrency: 1, baseBackoffMs: 1_000, staleLockMs: 5_000, nowFn: () => virtualNow },
    );

    // Attempt 1 fails -> backoff +1000ms
    await queue.processAvailableJobs(5);
    let job = await db.indexingJobs.get(up.enqueuedJobId!);
    expect(job?.status).toBe('queued');
    expect(job?.attempts).toBe(1);
    expect(job?.nextRunAt).toBe(virtualNow + 1_000);

    // Immediate run before backoff expires does not execute attempt 2
    await queue.processAvailableJobs(5);
    expect(callCount).toBe(1);

    // Advance virtual clock cleanly past backoff -> attempt 2 fails -> backoff +2000ms
    virtualNow += 1_500;
    await queue.processAvailableJobs(5);
    job = await db.indexingJobs.get(up.enqueuedJobId!);
    expect(job?.attempts).toBe(2);
    expect(job?.nextRunAt).toBe(virtualNow + 2_000);

    // Simulate SW crash leaving job stuck in 'processing' past staleLockMs
    await db.indexingJobs.update(up.enqueuedJobId!, {
      status: 'processing',
      lockedAt: virtualNow - 10_000,
      nextRunAt: virtualNow,
    });
    const recovered = await queue.recoverInterruptedJobs();
    expect(recovered).toBe(1);

    // Attempt 3 succeeds cleanly
    const finalOut = await queue.processAvailableJobs(5);
    expect(finalOut.succeeded).toBe(1);
    const updatedDoc = await db.documents.get(up.documentId);
    expect(updatedDoc?.indexingStatus).toBe('fully_indexed');
    await db.delete();
  });

  it('switches embedding models cleanly during partial indexing without mixing incompatible vectors', async () => {
    const { db, repo } = await makeStressRepo('model_switch_partial');
    const docIds: string[] = [];
    for (let i = 0; i < 3; i++) {
      const res = await repo.upsertCapturedPage({
        normalizedUrl: `https://example.net/article/${i}`,
        domain: 'example.net',
        title: `Multilingual Guide ${i}`,
        description: 'Embeddings migration check',
        text: `Article ${i} covering vector quantization and semantic similarity retrieval.`,
        originalCharCount: 78,
        isTruncated: false,
        visitedAt: 50_000 + i * 100,
      });
      docIds.push(res.documentId);
    }

    const q1 = new DurableIndexingQueue(
      db,
      repo,
      async (_docId, chunks) => ({
        model: 'Xenova/all-MiniLM-L6-v2',
        vectors: chunks.map((_, idx) => fakeNormalizedVec(idx + 1)),
      }),
      { concurrency: 2 },
    );
    // Index only 2 of 3 initially
    await q1.processAvailableJobs(2);
    expect(await db.embeddings.count()).toBe(2);

    // Switch embedding model before doc 3 completes
    const mig = await repo.migrateEmbeddingModel('Xenova/multilingual-e5-small');
    expect(mig.requeuedDocuments).toBe(3);
    expect(await db.embeddings.count()).toBe(0);

    const q2 = new DurableIndexingQueue(
      db,
      repo,
      async (_docId, chunks) => ({
        model: 'Xenova/multilingual-e5-small',
        vectors: chunks.map((_, idx) => fakeNormalizedVec(idx + 20)),
      }),
      { concurrency: 2 },
    );
    await q2.processAvailableJobs(10);
    const allEmbs = await db.embeddings.toArray();
    expect(allEmbs).toHaveLength(3);
    expect(allEmbs.every((e) => e.model === 'Xenova/multilingual-e5-small')).toBe(true);
    await db.delete();
  });

  it('cancels out-of-order rapid search responses in Zustand store cleanly', async () => {
    const resolvers = new Map<string, (val: { ok: true; data: SearchResponsePayload }) => void>();

    (globalThis as unknown as { chrome: unknown }).chrome = {
      runtime: {
        sendMessage: vi.fn((msg: { type: string; query?: string }) => {
          if (msg.type === 'SEARCH_MEMORIES') {
            return new Promise((resolve) => {
              resolvers.set(msg.query ?? '', resolve);
            });
          }
          return Promise.resolve({ ok: true, data: {} });
        }),
        onMessage: { addListener: vi.fn() },
      },
    };

    useRewindStore.setState({
      vaultStatus: { state: 'unconfigured', autoLockMinutes: 15, hasRecoveryKey: false },
      vaultEpoch: 0,
      searchSeq: 0,
      searchResults: [],
      searchQuery: '',
      isSearching: false,
    });

    const p1 = useRewindStore.getState().runSearch('docker');
    const p2 = useRewindStore.getState().runSearch('kubernetes');
    const p3 = useRewindStore.getState().runSearch('postgresql');

    const makeResp = (label: string): { ok: true; data: SearchResponsePayload } => ({
      ok: true,
      data: {
        cleanedQuery: label,
        interpretedFilters: {},
        durationMs: 5,
        usedSemantic: false,
        results: [
          {
            document: {
              id: `doc_${label}`,
              url: `https://example.org/${label}`,
              domain: 'example.org',
              title: `Result for ${label}`,
              description: '',
              text: label,
              category: 'documentation',
              contentHash: label,
              firstVisitedAt: 1,
              lastVisitedAt: 1,
              visitCount: 1,
              wordCount: 1,
              charCount: label.length,
              originalCharCount: label.length,
              isTruncated: false,
              source: 'captured',
              indexingStatus: 'fully_indexed',
              chunkCount: 1,
              embeddedChunkCount: 1,
              updatedAt: 1,
            },
            score: 1,
            keywordScore: 1,
            semanticScore: 0,
            snippet: label,
            matchedTerms: [label],
            matchSource: 'keyword',
          },
        ],
      },
    });

    // Deliberately resolve latest ('postgresql') FIRST and earliest ('docker') LAST
    resolvers.get('postgresql')!(makeResp('postgresql'));
    await p3;
    resolvers.get('docker')!(makeResp('docker'));
    await p1;
    resolvers.get('kubernetes')!(makeResp('kubernetes'));
    await p2;

    expect(useRewindStore.getState().searchResults).toHaveLength(1);
    expect(useRewindStore.getState().searchResults[0]?.document.title).toBe('Result for postgresql');
    expect(useRewindStore.getState().isSearching).toBe(false);
  });

  it('maintains cache, knowledge graph, collection, and retention consistency across deletions & aborts', async () => {
    const { db, repo } = await makeStressRepo('cleanup_and_graph');
    await repo.updateSettings({ retentionDays: 7 });
    const now = 10_000_000_000;
    const staleTs = now - 15 * 24 * 60 * 60 * 1000;

    const oldDoc = await repo.upsertCapturedPage({
      normalizedUrl: 'https://old.example.org/k8s',
      domain: 'old.example.org',
      title: 'Old Kubernetes Article',
      description: 'Legacy cluster networking',
      text: 'Kubernetes pod networking and legacy CNI configuration article.',
      originalCharCount: 64,
      isTruncated: false,
      visitedAt: staleTs,
    });
    const freshDoc = await repo.upsertCapturedPage({
      normalizedUrl: 'https://fresh.example.org/k8s',
      domain: 'fresh.example.org',
      title: 'Modern Kubernetes CNI',
      description: 'eBPF Cilium networking',
      text: 'Modern Kubernetes cluster networking using Cilium eBPF datapath.',
      originalCharCount: 64,
      isTruncated: false,
      visitedAt: now - 1_000,
    });

    const q = new DurableIndexingQueue(db, repo, async (_id, chunks) => ({
      model: 'Xenova/all-MiniLM-L6-v2',
      vectors: chunks.map(() => fakeNormalizedVec(7)),
    }));
    await q.processAvailableJobs(10);
    await syncAutoCollections(db, 20);

    const vectorCache = new VectorIndexCache();
    const keywordCache = new KeywordPostingCache();
    const beforeDel = await executeHybridSearch(db, 'kubernetes networking', {
      vectorCache,
      keywordCache,
      embedQuery: async () => fakeNormalizedVec(7),
    });
    expect(beforeDel.results.length).toBe(2);

    // Retention sweep must evict stale doc + cascade graph edges & indexes cleanly
    const purged = await repo.enforceRetentionAndBudget(now);
    expect(purged.deletedCount).toBe(1);
    vectorCache.invalidate();
    keywordCache.invalidate();

    const afterDel = await executeHybridSearch(db, 'kubernetes networking', {
      vectorCache,
      keywordCache,
      embedQuery: async () => fakeNormalizedVec(7),
    });
    expect(afterDel.results.map((r) => r.document.id)).toEqual([freshDoc.documentId]);
    expect(await db.graphEdges.where('sourceDocId').equals(oldDoc.documentId).count()).toBe(0);
    expect(await getRelatedMemories(db, freshDoc.documentId, 5)).toEqual([]);

    // Interrupted backup restore via AbortSignal & large conversation bounding
    const bigConv: ChatMessageRecord[] = Array.from({ length: 40 }, (_, i) => ({
      id: `m_${i}`,
      conversationId: 'c_big',
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `Turn message #${i} mentioning kubernetes`,
      mode: 'local_extractive',
      citations: [],
      createdAt: i * 10,
    }));
    expect(boundConversationHistory(bigConv, 6)).toHaveLength(6);

    const badPreview = parseAndPreviewBackup('{not-valid-json');
    expect(badPreview.valid).toBe(false);

    const ac = new AbortController();
    ac.abort();
    const abortPayload: PortableBackupPayload = {
      format: 'rewind-backup',
      backupVersion: 1,
      schemaVersion: 6,
      exportedAt: new Date().toISOString(),
      includesEmbeddings: false,
      includesConversations: false,
      privacyNotice: '',
      modelMetadata: { embeddingModel: 'Xenova/all-MiniLM-L6-v2', dimensions: 384 },
      settings: {
        ...DEFAULT_SETTINGS,
        hasGeminiApiKey: false,
        updatedAt: now,
      },
      blockedDomains: [],
      documents: [
        {
          id: 'doc_abort_1',
          url: 'https://abort.example.org/1',
          domain: 'abort.example.org',
          title: 'Aborted Doc',
          description: '',
          text: 'Should not restore after abort',
          category: 'general',
          contentHash: 'ha',
          firstVisitedAt: 1,
          lastVisitedAt: 1,
          visitCount: 1,
          wordCount: 5,
          charCount: 30,
          originalCharCount: 30,
          isTruncated: false,
          source: 'captured',
          indexingStatus: 'keyword_indexed',
          chunkCount: 0,
          embeddedChunkCount: 0,
          updatedAt: 1,
        },
      ],
      visits: [],
      collections: [],
      collectionItems: [],
    };
    const abortRes = await restorePortableBackup(db, abortPayload, { signal: ac.signal });
    expect(abortRes.cancelled).toBe(true);
    expect(abortRes.restoredDocuments).toBe(0);
    await db.delete();
  });

  it('rejects vault migration safely when storage quota is insufficient and cascades deleteCollection memories cleanly', async () => {
    const { db, repo } = await makeStressRepo('quota_and_collection');
    const col = await repo.createCollection('Temporary Sprint Docs');
    const doc = await repo.upsertCapturedPage({
      normalizedUrl: 'https://sprint.example.dev/notes',
      domain: 'sprint.example.dev',
      title: 'Sprint Storage Allocation Notes',
      description: 'Quota test',
      text: 'Important sprint quota allocation design notes for indexed retrieval.',
      originalCharCount: 70,
      isTruncated: false,
      visitedAt: Date.now(),
    });
    await repo.addDocumentToCollection(col.id, doc.documentId);

    // Simulate navigator.storage.estimate() returning < 2 MB free quota remaining
    const origNav = (globalThis as unknown as { navigator?: Navigator }).navigator;
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        ...(origNav ?? {}),
        storage: {
          estimate: async () => ({ quota: 10 * 1024 * 1024, usage: 9.5 * 1024 * 1024 }),
        },
      },
    });
    try {
      await expect(
        repo.vault.enableVaultWithMigration('quota-test-pass', { iterations: 10_000 }),
      ).rejects.toThrow(/insufficient browser storage quota/i);
      expect(repo.vault.getStatus().state).toBe('unconfigured');
    } finally {
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: origNav });
    }

    // Deleting collection with deleteMemories=true removes underlying memories & search hits cleanly
    await repo.deleteCollection(col.id, true);
    expect(await db.documents.count()).toBe(0);
    expect(await db.collectionItems.count()).toBe(0);
    const emptyRes = await executeHybridSearch(db, 'sprint quota allocation', {});
    expect(emptyRes.results).toHaveLength(0);
    await db.delete();
  });
});

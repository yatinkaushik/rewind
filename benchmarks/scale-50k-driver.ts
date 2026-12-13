import { DEFAULT_EMBEDDING_MODEL } from '../src/ai/constants';
import { RewindRepository } from '../src/db/repository';
import { RewindDatabase } from '../src/db/schema';
import { assignDocumentToAutoCollection } from '../src/search/clustering';
import { executeHybridSearch } from '../src/search/hybrid-search';
import { tokenizeText } from '../src/search/tokenizer';
import { normalizeVector, VectorIndexCache } from '../src/search/vector';
import type {
  ChunkRecord,
  DocumentRecord,
  EmbeddingRecord,
  KeywordIndexEntry,
} from '../src/types/domain';

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Math.round(sorted[idx]! * 100) / 100;
}

function deterministicVec(seedText: string): Float32Array {
  const vec = new Float32Array(384);
  for (const tok of tokenizeText(seedText, { removeStopwords: false })) {
    let h = 2166136261;
    for (let i = 0; i < tok.length; i++) {
      h ^= tok.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    vec[Math.abs(h) % 384] = (vec[Math.abs(h) % 384] ?? 0) + 1;
  }
  return normalizeVector(vec);
}

async function runSyntheticTier(targetCount: number) {
  const dbName = `rewind-scale50k-${targetCount}`;
  const db = new RewindDatabase(dbName);
  await db.delete();
  await db.open();
  const repo = new RewindRepository(db);
  await repo.init();

  const topics = [
    'kubernetes calico cilium pod networking route',
    'postgresql btree gin brin jsonb index vacuum',
    'docker volumes overlay2 storage driver container',
    'react usememo usecallback render optimization',
    'python asyncio coroutine event loop taskgroup',
    'black cotton denim jacket under 2000 rupees',
    'backend software engineering internship 50000 stipend',
    'indiranagar bengaluru 2bhk rental apartment metro',
  ];

  const baseNow = Date.now();
  const ingestStart = performance.now();
  const BATCH = 2000;

  for (let start = 0; start < targetCount; start += BATCH) {
    const end = Math.min(targetCount, start + BATCH);
    const docs: DocumentRecord[] = [];
    const chunks: ChunkRecord[] = [];
    const embs: EmbeddingRecord[] = [];
    const kws: KeywordIndexEntry[] = [];

    for (let i = start; i < end; i++) {
      const topic = topics[i % topics.length]!;
      const id = `syn_${i}`;
      const domain = `node${i % 120}.example.org`;
      const title = `${topic} reference doc ${i}`;
      const text = `Synthetic scale entry ${i} covering ${topic} patterns, diagnostics, and deployment configuration ${i}.`;
      const visitedAt = baseNow - (i % 60) * 86_400_000;
      docs.push({
        id,
        url: `https://${domain}/p/${i}`,
        domain,
        title,
        description: text.slice(0, 90),
        text,
        category: i % 3 === 0 ? 'documentation' : 'article',
        contentHash: `h_${i}`,
        firstVisitedAt: visitedAt,
        lastVisitedAt: visitedAt,
        visitCount: 1,
        wordCount: 14,
        charCount: text.length,
        originalCharCount: text.length,
        isTruncated: false,
        source: 'captured',
        indexingStatus: 'fully_indexed',
        chunkCount: 1,
        embeddedChunkCount: 1,
        updatedAt: visitedAt,
      });

      const chunkId = `${id}#0`;
      chunks.push({
        id: chunkId,
        documentId: id,
        chunkIndex: 0,
        text: `${title}\n\n${text}`,
        tokenCount: 22,
        charStart: 0,
        charEnd: text.length,
      });

      const v = deterministicVec(`${topic} ${i % 19}`);
      const copy = new Float32Array(384);
      copy.set(v);
      embs.push({
        chunkId,
        documentId: id,
        model: DEFAULT_EMBEDDING_MODEL,
        dimensions: 384,
        vector: copy.buffer,
        createdAt: visitedAt,
      });

      const toks = Array.from(new Set(tokenizeText(`${title} ${topic}`)));
      for (const t of toks) {
        kws.push({ term: t, documentId: id, tf: 1, titleTf: 1, docLength: 18 });
      }
    }

    await db.documents.bulkPut(docs);
    await db.chunks.bulkPut(chunks);
    await db.embeddings.bulkPut(embs);
    await db.keywordIndex.bulkPut(kws);
  }
  const ingestMs = Math.round(performance.now() - ingestStart);

  // Measure cold VectorIndexCache load + first query
  const cache = new VectorIndexCache();
  const coldStart = performance.now();
  await cache.getAll(db);
  const firstRes = await executeHybridSearch(db, topics[0]!, {
    vectorCache: cache,
    modelId: DEFAULT_EMBEDDING_MODEL,
    embedQuery: async (q) => deterministicVec(q),
    limit: 10,
  });
  const coldInitAndSearchMs = Math.round((performance.now() - coldStart) * 100) / 100;

  // Measure warm retrieval (25 queries -> p50, p95, p99)
  const warmTimes: number[] = [];
  for (let q = 0; q < 25; q++) {
    const queryStr = topics[q % topics.length]!;
    const qv = deterministicVec(queryStr);
    const t0 = performance.now();
    await executeHybridSearch(db, queryStr, {
      vectorCache: cache,
      modelId: DEFAULT_EMBEDDING_MODEL,
      embedQuery: async () => qv,
      limit: 10,
    });
    warmTimes.push(performance.now() - t0);
  }
  warmTimes.sort((a, b) => a - b);

  // Measure incremental auto-collection clustering overhead across 5 docs
  const clusterTimes: number[] = [];
  for (let c = 0; c < 5; c++) {
    const t0 = performance.now();
    await assignDocumentToAutoCollection(db, `syn_${c * 7}`);
    clusterTimes.push(performance.now() - t0);
  }
  clusterTimes.sort((a, b) => a - b);

  const est = await navigator.storage?.estimate?.().catch(() => null);
  const mem = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
  const vectorCacheMb = Math.round(((targetCount * 384 * 4) / (1024 * 1024)) * 100) / 100;

  await db.delete();

  return {
    syntheticDocumentCount: targetCount,
    ingestMs,
    coldInitAndSearchMs,
    warmRetrievalMs: {
      p50: percentile(warmTimes, 50),
      p95: percentile(warmTimes, 95),
      p99: percentile(warmTimes, 99),
    },
    incrementalClusterMs: {
      p50: percentile(clusterTimes, 50),
      p95: percentile(clusterTimes, 95),
    },
    firstResultCount: firstRes.results.length,
    vectorCacheApproxMb: vectorCacheMb,
    indexedDbStorageMb: est?.usage ? Math.round((est.usage / (1024 * 1024)) * 100) / 100 : null,
    jsHeapMb: mem?.usedJSHeapSize
      ? Math.round((mem.usedJSHeapSize / (1024 * 1024)) * 100) / 100
      : null,
  };
}

async function runAllScaleTiers() {
  const tiers = [10_000, 25_000, 50_000];
  const results = [];
  for (const t of tiers) {
    results.push(await runSyntheticTier(t));
  }
  return results;
}

(globalThis as unknown as { __runScale50k?: typeof runAllScaleTiers }).__runScale50k = runAllScaleTiers;

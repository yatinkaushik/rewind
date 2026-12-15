import { DEFAULT_EMBEDDING_MODEL } from '../src/ai/constants';
import { RewindRepository } from '../src/db/repository';
import { RewindDatabase } from '../src/db/schema';
import { assignDocumentToAutoCollection } from '../src/search/clustering';
import { KeywordPostingCache } from '../src/search/bm25';
import { executeHybridSearch } from '../src/search/hybrid-search';
import { quantizeFloat32ToInt8 } from '../src/search/quantization';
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

async function runSyntheticScaleTier(
  targetCount: number,
  options: { storeAsInt8?: boolean; enableVault?: boolean } = {},
) {
  const storeAsInt8 = options.storeAsInt8 ?? true;
  const enableVault = options.enableVault ?? false;
  const dbName = `rewind-scale100k-${targetCount}-${storeAsInt8 ? 'q8' : 'f32'}-${enableVault ? 'enc' : 'plain'}`;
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
      if (storeAsInt8) {
        const { qVec, scale } = quantizeFloat32ToInt8(v);
        const copyQ = new Int8Array(qVec);
        embs.push({
          chunkId,
          documentId: id,
          model: DEFAULT_EMBEDDING_MODEL,
          dimensions: 384,
          vectorFormat: 'int8_q1',
          qScale: scale,
          vector: copyQ.buffer,
          createdAt: visitedAt,
        });
      } else {
        const copy = new Float32Array(384);
        copy.set(v);
        embs.push({
          chunkId,
          documentId: id,
          model: DEFAULT_EMBEDDING_MODEL,
          dimensions: 384,
          vectorFormat: 'float32',
          vector: copy.buffer,
          createdAt: visitedAt,
        });
      }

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
  console.log(`[scale:${targetCount}] ingested in ${ingestMs}ms`);

  let vaultUnlockMs: number | null = null;
  let vaultMigrationMs: number | null = null;
  if (enableVault) {
    const migStart = performance.now();
    await repo.vault.enableVaultWithMigration('BenchVault!2026', { iterations: 100_000 });
    vaultMigrationMs = Math.round(performance.now() - migStart);
    repo.vault.lock('bench');
    const unlockStart = performance.now();
    await repo.vault.unlock('BenchVault!2026');
    vaultUnlockMs = Math.round((performance.now() - unlockStart) * 100) / 100;
  }

  // Measure cold VectorIndexCache load + cold uncached first query
  const cache = new VectorIndexCache(120_000);
  const kwCache = new KeywordPostingCache(1_000_000);
  const coldStart = performance.now();
  await cache.getPacked(db, repo.vault);
  const coldVectorLoadMs = Math.round((performance.now() - coldStart) * 100) / 100;

  const firstQueryStart = performance.now();
  const firstRes = await executeHybridSearch(db, topics[0]!, {
    vectorCache: cache,
    keywordCache: kwCache,
    modelId: DEFAULT_EMBEDDING_MODEL,
    vault: repo.vault,
    embedQuery: async (q) => deterministicVec(q),
    limit: 10,
  });
  const firstSearchMs = Math.round((performance.now() - firstQueryStart) * 100) / 100;

  // Measure Uncached-BM25 + Warm-Vector retrieval latency (cold terms against warm VectorIndexCache)
  const uncachedBm25Times: number[] = [];
  for (let q = 1; q < topics.length; q++) {
    const queryStr = topics[q]!;
    const qv = deterministicVec(queryStr);
    const t0 = performance.now();
    await executeHybridSearch(db, queryStr, {
      vectorCache: cache,
      keywordCache: kwCache,
      modelId: DEFAULT_EMBEDDING_MODEL,
      vault: repo.vault,
      embedQuery: async () => qv,
      limit: 10,
    });
    uncachedBm25Times.push(performance.now() - t0);
  }
  uncachedBm25Times.sort((a, b) => a - b);

  // Measure warm retrieval (25 queries with active caches -> p50, p95, p99)
  const warmTimes: number[] = [];
  for (let q = 0; q < 25; q++) {
    const queryStr = topics[q % topics.length]!;
    const qv = deterministicVec(queryStr);
    const t0 = performance.now();
    await executeHybridSearch(db, queryStr, {
      vectorCache: cache,
      keywordCache: kwCache,
      modelId: DEFAULT_EMBEDDING_MODEL,
      vault: repo.vault,
      embedQuery: async () => qv,
      limit: 10,
    });
    warmTimes.push(performance.now() - t0);
  }
  warmTimes.sort((a, b) => a - b);

  // Measure incremental auto-collection clustering overhead on <= 25k plain DB
  let clusterP50Ms: number | null = null;
  if (targetCount <= 25_000 && !enableVault) {
    const clusterTimes: number[] = [];
    for (let c = 0; c < 3; c++) {
      const t0 = performance.now();
      await assignDocumentToAutoCollection(db, `syn_${c * 7}`, repo.vault);
      clusterTimes.push(performance.now() - t0);
    }
    clusterTimes.sort((a, b) => a - b);
    clusterP50Ms = percentile(clusterTimes, 50);
  }

  const est = await navigator.storage?.estimate?.().catch(() => null);
  const mem = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
  const packedHeapMb = Math.round((cache.getEstimatedHeapBytes() / (1024 * 1024)) * 100) / 100;

  cache.invalidate();
  await db.delete();

  return {
    syntheticDocumentCount: targetCount,
    storageFormat: storeAsInt8 ? 'int8_q1' : 'float32',
    encryptedVault: enableVault,
    ingestMs,
    vaultMigrationMs,
    vaultUnlockMs,
    coldVectorLoadMs,
    firstSearchMs,
    warmRetrievalMs: {
      p50: percentile(warmTimes, 50),
      p95: percentile(warmTimes, 95),
      p99: percentile(warmTimes, 99),
    },
    uncachedKeywordRetrievalP50Ms: percentile(uncachedBm25Times, 50),
    incrementalClusterP50Ms: clusterP50Ms,
    firstResultCount: firstRes.results.length,
    packedInt8CacheMb: packedHeapMb,
    indexedDbUsageMb: est?.usage ? Math.round((est.usage / (1024 * 1024)) * 100) / 100 : null,
    jsHeapMb: mem?.usedJSHeapSize
      ? Math.round((mem.usedJSHeapSize / (1024 * 1024)) * 100) / 100
      : null,
  };
}

(globalThis as unknown as { __runScaleTier?: typeof runSyntheticScaleTier }).__runScaleTier =
  runSyntheticScaleTier;

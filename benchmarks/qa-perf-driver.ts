import { synthesizeExtractiveAnswer } from '../src/ai/extractive-qa';
import { extractPageContent } from '../src/capture/extractor';
import { chunkDocumentText } from '../src/capture/chunker';
import { RewindRepository } from '../src/db/repository';
import { RewindDatabase } from '../src/db/schema';
import { KeywordPostingCache } from '../src/search/bm25';
import { executeHybridSearch } from '../src/search/hybrid-search';
import { quantizeFloat32ToInt8 } from '../src/search/quantization';
import { normalizeVector, VectorIndexCache } from '../src/search/vector';
import type { DocumentRecord, EmbeddingRecord, KeywordIndexEntry, ChunkRecord } from '../src/types/domain';

function makeVec(seed: number): Float32Array {
  const vec = new Float32Array(384);
  for (let i = 0; i < 8; i++) {
    vec[(seed * 17 + i * 31) % 384] = 1 + (i % 3) * 0.25;
  }
  return normalizeVector(vec);
}

function pctl(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  return Math.round(sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]! * 100) / 100;
}

async function seedSyntheticTier(
  db: RewindDatabase,
  repo: RewindRepository,
  docCount: number,
  chunksPerDoc = 2,
) {
  await repo.clearAllData(false);
  const now = Date.now();
  const docs: DocumentRecord[] = [];
  const chunks: ChunkRecord[] = [];
  const embs: EmbeddingRecord[] = [];
  const kwEntries: KeywordIndexEntry[] = [];

  for (let i = 0; i < docCount; i++) {
    const id = `doc_perf_${i}`;
    const topicWord = `topic${i % 40}`;
    const title = `Performance Benchmark Article ${i} on ${topicWord} and Storage`;
    const body = `Synthetic benchmark passage ${i} discussing ${topicWord}, distributed indexing, memory caches, and vector search latency.`;
    docs.push({
      id,
      url: `https://bench.example.org/p/${i}`,
      domain: `bench${i % 10}.example.org`,
      title,
      description: body.slice(0, 80),
      text: body,
      category: 'article',
      contentHash: `h_${i}`,
      firstVisitedAt: now - (i % 60) * 86_400_000,
      lastVisitedAt: now - (i % 30) * 86_400_000,
      visitCount: 1 + (i % 3),
      wordCount: 18,
      charCount: body.length,
      originalCharCount: body.length,
      isTruncated: false,
      source: 'captured',
      indexingStatus: 'fully_indexed',
      chunkCount: chunksPerDoc,
      embeddedChunkCount: chunksPerDoc,
      updatedAt: now,
    });

    for (let c = 0; c < chunksPerDoc; c++) {
      const chunkId = `${id}#${c}`;
      chunks.push({
        id: chunkId,
        documentId: id,
        chunkIndex: c,
        text: `${body} Chunk ${c}.`,
        tokenCount: 28,
        charStart: 0,
        charEnd: body.length,
      });
      const { qVec, scale } = quantizeFloat32ToInt8(makeVec(i + c));
      embs.push({
        chunkId,
        documentId: id,
        model: 'Xenova/all-MiniLM-L6-v2',
        dimensions: 384,
        vectorFormat: 'int8_q1',
        qScale: scale,
        vector: new Int8Array(qVec).buffer,
        createdAt: now,
      });
    }

    for (const term of ['synthetic', 'benchmark', topicWord, 'distributed', 'storage', 'latency']) {
      kwEntries.push({
        term,
        documentId: id,
        tf: 1,
        titleTf: term === topicWord ? 1 : 0,
        docLength: 20,
      });
    }
  }

  const BATCH = 1000;
  for (let i = 0; i < docs.length; i += BATCH) {
    await db.documents.bulkPut(docs.slice(i, i + BATCH));
    await db.chunks.bulkPut(chunks.slice(i * chunksPerDoc, (i + BATCH) * chunksPerDoc));
    await db.embeddings.bulkPut(embs.slice(i * chunksPerDoc, (i + BATCH) * chunksPerDoc));
    await db.keywordIndex.bulkPut(kwEntries.slice(i * 6, (i + BATCH) * 6));
  }
}

async function runPerformanceProfile() {
  const sampleHtml = `<!doctype html><html><head><title>Large Bench Article</title></head><body><main><article><h1>Large Bench Article</h1>${Array.from(
    { length: 40 },
    (_, i) =>
      `<p>Section ${i}: Distributed systems store vector embeddings and inverted indexes inside browser storage for fast local natural language search.</p>`,
  ).join('')}</article></main></body></html>`;
  const parsedDom = new DOMParser().parseFromString(sampleHtml, 'text/html');

  const capTimes: number[] = [];
  const chunkTimes: number[] = [];
  for (let i = 0; i < 20; i++) {
    const t0 = performance.now();
    const extracted = extractPageContent(parsedDom, `https://bench.example.org/cap/${i}`);
    capTimes.push(performance.now() - t0);
    const t1 = performance.now();
    chunkDocumentText(extracted.title, extracted.text);
    chunkTimes.push(performance.now() - t1);
  }

  const db = new RewindDatabase(`rewind-qa-perf-${Date.now()}`);
  const repo = new RewindRepository(db);
  await repo.init();

  const tiers = [100, 1000, 5000, 10000, 25000];
  const scaleResults: Array<Record<string, unknown>> = [];
  const vectorCache = new VectorIndexCache();
  const keywordCache = new KeywordPostingCache();
  const qVec = makeVec(7);

  for (const n of tiers) {
    const seedStart = performance.now();
    await seedSyntheticTier(db, repo, n, 2);
    const seedMs = Math.round(performance.now() - seedStart);
    vectorCache.invalidate();
    keywordCache.invalidate();

    const coldStart = performance.now();
    await executeHybridSearch(db, 'topic7 distributed storage latency', {
      vectorCache,
      keywordCache,
      limit: 20,
      embedQuery: async () => qVec,
    });
    const coldMs = Math.round((performance.now() - coldStart) * 100) / 100;

    const warmTimes: number[] = [];
    for (let q = 0; q < 20; q++) {
      const wt0 = performance.now();
      await executeHybridSearch(db, `topic${q % 40} distributed storage`, {
        vectorCache,
        keywordCache,
        limit: 20,
        embedQuery: async () => makeVec(q),
      });
      warmTimes.push(performance.now() - wt0);
    }
    const sortedWarm = [...warmTimes].sort((a, b) => a - b);

    // Measure Ask AI extractive latency
    const askT0 = performance.now();
    const askSearch = await executeHybridSearch(db, 'topic7 distributed storage latency', {
      vectorCache,
      keywordCache,
      limit: 8,
      embedQuery: async () => qVec,
    });
    synthesizeExtractiveAnswer({
      question: 'What does topic7 say about distributed storage?',
      retrievedResults: askSearch.results,
    });
    const askMs = Math.round((performance.now() - askT0) * 100) / 100;

    // Simulate cache invalidation spike right after single page capture
    vectorCache.invalidate();
    keywordCache.invalidate();
    const postInvalidateStart = performance.now();
    await executeHybridSearch(db, 'topic7 distributed storage latency', {
      vectorCache,
      keywordCache,
      limit: 20,
      embedQuery: async () => qVec,
    });
    const postInvalidateColdMs = Math.round((performance.now() - postInvalidateStart) * 100) / 100;

    const est = navigator.storage?.estimate ? await navigator.storage.estimate() : null;
    const mem = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
    scaleResults.push({
      docs: n,
      vectors: n * 2,
      seedMs,
      coldSearchMs: coldMs,
      postCacheInvalidationMs: postInvalidateColdMs,
      warmP50Ms: pctl(sortedWarm, 50),
      warmP95Ms: pctl(sortedWarm, 95),
      askAiMs: askMs,
      vectorCacheMb: Math.round(((await vectorCache.getPacked(db)).estimatedHeapBytes / (1024 * 1024)) * 100) / 100,
      storageUsageMb: est?.usage ? Math.round((est.usage / (1024 * 1024)) * 100) / 100 : null,
      jsHeapMb: mem ? Math.round((mem.usedJSHeapSize / (1024 * 1024)) * 100) / 100 : null,
    });
  }

  await db.delete();
  return {
    captureP50Ms: pctl([...capTimes].sort((a, b) => a - b), 50),
    chunkingP50Ms: pctl([...chunkTimes].sort((a, b) => a - b), 50),
    scaleResults,
  };
}

(globalThis as unknown as { __runPerformanceProfile: typeof runPerformanceProfile }).__runPerformanceProfile =
  runPerformanceProfile;

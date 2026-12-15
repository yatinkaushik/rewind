import { DEFAULT_EMBEDDING_MODEL } from '../src/ai/constants';
import { RewindRepository } from '../src/db/repository';
import { RewindDatabase } from '../src/db/schema';
import { searchBm25 } from '../src/search/bm25';
import { executeHybridSearch } from '../src/search/hybrid-search';
import { quantizeFloat32ToInt8 } from '../src/search/quantization';
import { tokenizeText } from '../src/search/tokenizer';
import { normalizeVector, searchSemanticVectors, VectorIndexCache } from '../src/search/vector';
import type { DocumentRecord, EmbeddingRecord, KeywordIndexEntry, ChunkRecord } from '../src/types/domain';

function detVec(seed: string) {
  const vec = new Float32Array(384);
  for (const tok of tokenizeText(seed, { removeStopwords: false })) {
    let h = 2166136261;
    for (let i = 0; i < tok.length; i++) {
      h ^= tok.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    vec[Math.abs(h) % 384] = (vec[Math.abs(h) % 384] ?? 0) + 1;
  }
  return normalizeVector(vec);
}

async function profile25k() {
  const db = new RewindDatabase('rewind-prof-25k');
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
  for (let start = 0; start < 25_000; start += 2500) {
    const docs: DocumentRecord[] = [];
    const chunks: ChunkRecord[] = [];
    const embs: EmbeddingRecord[] = [];
    const kws: KeywordIndexEntry[] = [];
    for (let i = start; i < start + 2500; i++) {
      const t = topics[i % topics.length]!;
      const id = `p_${i}`;
      const title = `${t} doc ${i}`;
      const text = `Scale doc ${i} ${t}`;
      docs.push({
        id,
        url: `https://n${i % 100}.example.org/${i}`,
        domain: `n${i % 100}.example.org`,
        title,
        description: text,
        text,
        category: 'documentation',
        contentHash: `h_${i}`,
        firstVisitedAt: baseNow,
        lastVisitedAt: baseNow - (i % 60) * 86400000,
        visitCount: 1,
        wordCount: 10,
        charCount: text.length,
        originalCharCount: text.length,
        isTruncated: false,
        source: 'captured',
        indexingStatus: 'fully_indexed',
        chunkCount: 1,
        embeddedChunkCount: 1,
        updatedAt: baseNow,
      });
      const v = detVec(`${t} ${i % 19}`);
      const q = quantizeFloat32ToInt8(v);
      chunks.push({ id: `${id}#0`, documentId: id, chunkIndex: 0, text, tokenCount: 10, charStart: 0, charEnd: text.length });
      embs.push({ chunkId: `${id}#0`, documentId: id, model: DEFAULT_EMBEDDING_MODEL, dimensions: 384, vectorFormat: 'int8_q1', qScale: q.scale, vector: new Int8Array(q.qVec).buffer, createdAt: baseNow });
      for (const tok of new Set(tokenizeText(title))) {
        kws.push({ term: tok, documentId: id, tf: 1, titleTf: 1, docLength: 10 });
      }
    }
    await db.documents.bulkPut(docs);
    await db.chunks.bulkPut(chunks);
    await db.embeddings.bulkPut(embs);
    await db.keywordIndex.bulkPut(kws);
  }

  const cache = new VectorIndexCache(120_000);
  await cache.getPacked(db);
  const qStr = topics[0]!;
  const qv = detVec(qStr);

  // Warm JIT
  await executeHybridSearch(db, qStr, { vectorCache: cache, modelId: DEFAULT_EMBEDDING_MODEL, embedQuery: async () => qv, limit: 10 });

  const bm25Times: number[] = [];
  const vecTimes: number[] = [];
  const hybTimes: number[] = [];
  for (let i = 0; i < 10; i++) {
    const t0 = performance.now();
    await searchBm25(db, topics[i % 8]!, 25_000);
    bm25Times.push(performance.now() - t0);

    const t1 = performance.now();
    await searchSemanticVectors(db, qv, { cache, modelId: DEFAULT_EMBEDDING_MODEL, minScore: 0.25, topK: 40 });
    vecTimes.push(performance.now() - t1);

    const t2 = performance.now();
    await executeHybridSearch(db, topics[i % 8]!, { vectorCache: cache, modelId: DEFAULT_EMBEDDING_MODEL, embedQuery: async () => qv, limit: 10 });
    hybTimes.push(performance.now() - t2);
  }

  await db.delete();
  const med = (a: number[]) => Math.round([...a].sort((x, y) => x - y)[Math.floor(a.length / 2)]! * 100) / 100;
  return { bm25MedianMs: med(bm25Times), vecInt8MedianMs: med(vecTimes), hybridMedianMs: med(hybTimes) };
}
(globalThis as unknown as { __profile25k?: typeof profile25k }).__profile25k = profile25k;

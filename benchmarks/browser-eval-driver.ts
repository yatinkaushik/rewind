import { REAL_EVAL_CORPUS, REAL_EVAL_QUERIES, type EvalQuery } from './real-corpus';
import { RewindRepository } from '../src/db/repository';
import { RewindDatabase } from '../src/db/schema';
import { searchBm25 } from '../src/search/bm25';
import { executeHybridSearch } from '../src/search/hybrid-search';
import { parseNaturalLanguageQuery } from '../src/search/query-parser';
import { fuseResultsRrf } from '../src/search/rrf';
import { tokenizeText } from '../src/search/tokenizer';
import { normalizeVector, searchSemanticVectors, VectorIndexCache } from '../src/search/vector';
import type {
  ChunkRecord,
  DocumentRecord,
  EmbeddingRecord,
  KeywordIndexEntry,
} from '../src/types/domain';

async function embedViaOffscreen(texts: string[], modelId = 'Xenova/all-MiniLM-L6-v2'): Promise<Float32Array[]> {
  const vectors: Float32Array[] = [];
  // Batch in chunks of 16 to stay within message validation caps
  for (let i = 0; i < texts.length; i += 16) {
    const batch = texts.slice(i, i + 16);
    const res = (await chrome.runtime.sendMessage({
      type: 'OFFSCREEN_EMBED_TEXTS',
      texts: batch,
      modelId,
    })) as { ok: boolean; data?: { vectors: number[][] }; error?: string };
    if (!res?.ok || !res.data) {
      throw new Error(res?.error ?? 'Offscreen embedding failed');
    }
    for (const arr of res.data.vectors) {
      vectors.push(new Float32Array(arr));
    }
  }
  return vectors;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Math.round(sorted[idx]! * 100) / 100;
}

function computeIrMetrics(
  items: Array<{ query: EvalQuery; rankedIds: string[] }>,
) {
  let r1 = 0;
  let r5 = 0;
  let r10 = 0;
  let p5Sum = 0;
  let mrr = 0;
  let ndcg10 = 0;

  for (const { query, rankedIds } of items) {
    const relSet = new Set(query.relevantIds);
    if (relSet.size === 0) continue;

    const top1 = rankedIds.slice(0, 1);
    const top5 = rankedIds.slice(0, 5);
    const top10 = rankedIds.slice(0, 10);

    if (top1.some((id) => relSet.has(id))) r1++;
    if (top5.some((id) => relSet.has(id))) r5++;
    if (top10.some((id) => relSet.has(id))) r10++;

    const hitsAt5 = top5.filter((id) => relSet.has(id)).length;
    p5Sum += hitsAt5 / 5;

    const firstRank = rankedIds.findIndex((id) => relSet.has(id));
    if (firstRank !== -1 && firstRank < 10) {
      mrr += 1 / (firstRank + 1);
    }

    let dcg = 0;
    top10.forEach((id, idx) => {
      if (relSet.has(id)) {
        dcg += 1 / Math.log2(idx + 2);
      }
    });
    const idealCount = Math.min(relSet.size, 10);
    let idcg = 0;
    for (let i = 0; i < idealCount; i++) {
      idcg += 1 / Math.log2(i + 2);
    }
    ndcg10 += idcg > 0 ? dcg / idcg : 0;
  }

  const n = Math.max(1, items.filter((i) => i.query.relevantIds.length > 0).length);
  return {
    queries: n,
    recallAt1: Math.round((r1 / n) * 1000) / 10,
    recallAt5: Math.round((r5 / n) * 1000) / 10,
    recallAt10: Math.round((r10 / n) * 1000) / 10,
    precisionAt5: Math.round((p5Sum / n) * 1000) / 1000,
    mrr: Math.round((mrr / n) * 1000) / 1000,
    ndcgAt10: Math.round((ndcg10 / n) * 1000) / 1000,
  };
}

function deterministicScaleEmbed(text: string): Float32Array {
  const vec = new Float32Array(384);
  const tokens = tokenizeText(text, { removeStopwords: false });
  for (const tok of tokens) {
    let h = 2166136261;
    for (let i = 0; i < tok.length; i++) {
      h ^= tok.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    vec[Math.abs(h) % 384] = (vec[Math.abs(h) % 384] ?? 0) + 1;
  }
  return normalizeVector(vec);
}

async function runPhase2And3(options: { runFullEval: boolean; label: string }) {
  const now = Date.now();
  const warmupStart = performance.now();
  const warmupRes = (await chrome.runtime.sendMessage({
    type: 'WARMUP_EMBEDDINGS',
  })) as { ok: boolean; data?: { backend: string; modelId: string; state: string } };
  const modelInitMs = Math.round(performance.now() - warmupStart);

  // Measure single-query, single-doc, and batch embedding latency
  const singleQueryLatencies: number[] = [];
  const sampleQueries = [
    'inexpensive accommodation close to work',
    'recover unused disk capacity',
    'employment opportunities for fresh graduates',
    'Kubernetes networking Calico Cilium',
    'black jacket under 2000 rupees',
  ];
  for (const q of sampleQueries) {
    const t0 = performance.now();
    await embedViaOffscreen([q]);
    singleQueryLatencies.push(performance.now() - t0);
  }
  singleQueryLatencies.sort((a, b) => a - b);

  const singleDocSample = REAL_EVAL_CORPUS[0]!;
  const docEmbedTimes: number[] = [];
  for (let i = 0; i < 5; i++) {
    const t0 = performance.now();
    await embedViaOffscreen([`${singleDocSample.title}\n\n${singleDocSample.text}`]);
    docEmbedTimes.push(performance.now() - t0);
  }
  docEmbedTimes.sort((a, b) => a - b);

  // Batch throughput on 32 passages
  const batchTexts = REAL_EVAL_CORPUS.slice(0, 32).map((d) => `${d.title}\n\n${d.text}`);
  const batchStart = performance.now();
  await embedViaOffscreen(batchTexts);
  const batchMs = Math.round(performance.now() - batchStart);

  if (!options.runFullEval) {
    return {
      backendLabel: options.label,
      modelStatus: warmupRes.data,
      modelInitMs,
      singleQueryEmbedP50Ms: percentile(singleQueryLatencies, 50),
      singleQueryEmbedP95Ms: percentile(singleQueryLatencies, 95),
      singleDocEmbedP50Ms: percentile(docEmbedTimes, 50),
      batch32DocsMs: batchMs,
      batchThroughputDocsPerSec: Math.round((32 / (batchMs / 1000)) * 10) / 10,
    };
  }

  // --- Phase 2: Seed 100-doc corpus into real Chromium IndexedDB with REAL MiniLM embeddings ---
  const db = new RewindDatabase('rewind-real-eval-db');
  await db.delete();
  await db.open();
  const repo = new RewindRepository(db);
  await repo.init();

  const evalDocIdToCorpusId = new Map<string, string>();
  const corpusIdToDocId = new Map<string, string>();

  const corpusIngestStart = performance.now();
  const chunkTexts: string[] = [];
  const docIdsInOrder: string[] = [];

  for (const item of REAL_EVAL_CORPUS) {
    const up = await repo.upsertCapturedPage({
      normalizedUrl: item.url,
      domain: item.domain,
      title: item.title,
      description: item.text.slice(0, 120),
      text: item.text,
      categoryHint: item.category,
      originalCharCount: item.text.length,
      isTruncated: false,
      visitedAt: now - item.daysAgo * 86_400_000,
    });
    evalDocIdToCorpusId.set(up.documentId, item.id);
    corpusIdToDocId.set(item.id, up.documentId);
    const chunks = await db.chunks.where('documentId').equals(up.documentId).sortBy('chunkIndex');
    chunkTexts.push(chunks[0]?.text ?? `${item.title}\n\n${item.text}`);
    docIdsInOrder.push(up.documentId);
  }

  const realDocVectors = await embedViaOffscreen(chunkTexts);
  for (let i = 0; i < docIdsInOrder.length; i++) {
    const docId = docIdsInOrder[i]!;
    const chunks = await db.chunks.where('documentId').equals(docId).sortBy('chunkIndex');
    await repo.saveChunkEmbeddings(docId, 'Xenova/all-MiniLM-L6-v2', [
      { chunkId: chunks[0]!.id, vector: realDocVectors[i]! },
    ]);
  }
  const corpus100IngestWithRealEmbedMs = Math.round(performance.now() - corpusIngestStart);

  // Pre-embed all 62 queries with REAL MiniLM
  const queryTexts = REAL_EVAL_QUERIES.map((q) => parseNaturalLanguageQuery(q.query, now).cleanedQuery);
  const queryVecs = await embedViaOffscreen(queryTexts);
  const vectorCache = new VectorIndexCache();

  // Warm cache & measure cold vs warm search latencies at 100 real docs
  const allDocs = await db.documents.toArray();
  const docsById = new Map<string, DocumentRecord>(allDocs.map((d) => [d.id, d]));

  const kwResults: Array<{ query: EvalQuery; rankedIds: string[] }> = [];
  const semResults: Array<{ query: EvalQuery; rankedIds: string[] }> = [];
  const hybResults: Array<{ query: EvalQuery; rankedIds: string[] }> = [];
  const hybNoRecencyResults: Array<{ query: EvalQuery; rankedIds: string[] }> = [];
  const zeroResultDiagnostics: Array<{ id: string; query: string; kwCount: number; topSemScore: number; hybridCount: number }> = [];
  const failedQueries: Array<{ id: string; kind: string; query: string; expected: string[]; gotTop3: string[] }> = [];

  const e2eLatencies100: number[] = [];
  const retrievalLatencies100: number[] = [];

  for (let i = 0; i < REAL_EVAL_QUERIES.length; i++) {
    const eq = REAL_EVAL_QUERIES[i]!;
    const qVec = queryVecs[i]!;

    // 1. Keyword only (BM25)
    const kw = await searchBm25(db, eq.query, REAL_EVAL_CORPUS.length);
    kwResults.push({
      query: eq,
      rankedIds: kw.map((h) => evalDocIdToCorpusId.get(h.documentId) ?? h.documentId),
    });

    // 2. Semantic only (real MiniLM cosine)
    const sem = await searchSemanticVectors(db, qVec, { cache: vectorCache, minScore: 0.0 });
    semResults.push({
      query: eq,
      rankedIds: sem.map((h) => evalDocIdToCorpusId.get(h.documentId) ?? h.documentId),
    });

    // 3. Hybrid RRF (production executeHybridSearch)
    const tRet = performance.now();
    const hyb = await executeHybridSearch(db, eq.query, {
      vectorCache,
      embedQuery: async () => qVec,
      limit: 10,
      now,
    });
    retrievalLatencies100.push(performance.now() - tRet);

    if (i < 15) {
      const tE2e = performance.now();
      await executeHybridSearch(db, eq.query, {
        vectorCache,
        embedQuery: async (q) => (await embedViaOffscreen([q]))[0]!,
        limit: 10,
        now,
      });
      e2eLatencies100.push(performance.now() - tE2e);
    }

    const mappedHyb = hyb.results.map((r) => evalDocIdToCorpusId.get(r.document.id) ?? r.document.id);
    hybResults.push({ query: eq, rankedIds: mappedHyb });

    // 4. Hybrid without recency signal (ablation comparison)
    const fusedNoRecency = fuseResultsRrf({
      keywordHits: kw.slice(0, 30),
      semanticHits: sem.filter((s) => s.score >= 0.12).slice(0, 30),
      documentsById: docsById,
      chunkTextById: new Map(),
      queryTerms: tokenizeText(eq.query),
      k: 60,
      now: 0, // disables recency decay differences
    });
    hybNoRecencyResults.push({
      query: eq,
      rankedIds: fusedNoRecency.slice(0, 10).map((r) => evalDocIdToCorpusId.get(r.document.id) ?? r.document.id),
    });

    if (eq.kind === 'zero_result') {
      zeroResultDiagnostics.push({
        id: eq.id,
        query: eq.query,
        kwCount: kw.length,
        topSemScore: Math.round((sem[0]?.score ?? 0) * 1000) / 1000,
        hybridCount: hyb.results.length,
      });
    } else if (eq.kind !== 'multilingual') {
      const relSet = new Set(eq.relevantIds);
      if (!mappedHyb.slice(0, 5).some((id) => relSet.has(id))) {
        failedQueries.push({
          id: eq.id,
          kind: eq.kind,
          query: eq.query,
          expected: eq.relevantIds,
          gotTop3: mappedHyb.slice(0, 3),
        });
      }
    }
  }

  const filterBy = (arr: Array<{ query: EvalQuery; rankedIds: string[] }>, pred: (q: EvalQuery) => boolean) =>
    arr.filter((x) => pred(x.query));

  const englishPrimaryAndHeld = (q: EvalQuery) => q.relevantIds.length > 0 && q.kind !== 'multilingual';
  const primaryEnglish = (q: EvalQuery) => q.split === 'primary' && englishPrimaryAndHeld(q);
  const heldOutEnglish = (q: EvalQuery) => q.split === 'held_out' && englishPrimaryAndHeld(q);
  const multilingual = (q: EvalQuery) => q.kind === 'multilingual';

  const relevanceSummary = {
    corpusSize: REAL_EVAL_CORPUS.length,
    totalQueries: REAL_EVAL_QUERIES.length,
    englishOverall: {
      keywordOnly: computeIrMetrics(filterBy(kwResults, englishPrimaryAndHeld)),
      semanticOnly: computeIrMetrics(filterBy(semResults, englishPrimaryAndHeld)),
      hybridRrf: computeIrMetrics(filterBy(hybResults, englishPrimaryAndHeld)),
      hybridNoRecency: computeIrMetrics(filterBy(hybNoRecencyResults, englishPrimaryAndHeld)),
    },
    primarySplit: {
      keywordOnly: computeIrMetrics(filterBy(kwResults, primaryEnglish)),
      semanticOnly: computeIrMetrics(filterBy(semResults, primaryEnglish)),
      hybridRrf: computeIrMetrics(filterBy(hybResults, primaryEnglish)),
    },
    heldOutSplit: {
      keywordOnly: computeIrMetrics(filterBy(kwResults, heldOutEnglish)),
      semanticOnly: computeIrMetrics(filterBy(semResults, heldOutEnglish)),
      hybridRrf: computeIrMetrics(filterBy(hybResults, heldOutEnglish)),
    },
    multilingualHindiHinglish: {
      keywordOnly: computeIrMetrics(filterBy(kwResults, multilingual)),
      semanticOnly: computeIrMetrics(filterBy(semResults, multilingual)),
      hybridRrf: computeIrMetrics(filterBy(hybResults, multilingual)),
    },
    zeroResultDiagnostics,
    failedEnglishTop5Queries: failedQueries,
  };

  await db.delete();

  // --- Phase 3: Real Chromium IndexedDB Scale Benchmark (100 / 1,000 / 10,000 docs) ---
  const scaleResults = [];
  for (const scale of [100, 1000, 10000]) {
    const sDb = new RewindDatabase(`rewind-browser-scale-${scale}`);
    await sDb.delete();
    await sDb.open();

    const ingestStart = performance.now();
    const batchSize = 250;
    for (let start = 0; start < scale; start += batchSize) {
      const end = Math.min(scale, start + batchSize);
      const docs: DocumentRecord[] = [];
      const chunks: ChunkRecord[] = [];
      const embs: EmbeddingRecord[] = [];
      const kwEntries: KeywordIndexEntry[] = [];

      for (let i = start; i < end; i++) {
        const base = REAL_EVAL_CORPUS[i % REAL_EVAL_CORPUS.length]!;
        const id = `scale_${i}`;
        const title = `${base.title} #${i}`;
        const text = `${base.text} Record index ${i}.`;
        const tokens = tokenizeText(`${title} ${text}`);

        docs.push({
          id,
          url: `https://${base.domain}/scale/${i}`,
          domain: base.domain,
          title,
          description: text.slice(0, 100),
          text,
          category: base.category,
          contentHash: `sh_${i}`,
          firstVisitedAt: now - (i % 30) * 86_400_000,
          lastVisitedAt: now - (i % 30) * 86_400_000,
          visitCount: 1,
          wordCount: text.split(/\s+/).length,
          charCount: text.length,
          originalCharCount: text.length,
          isTruncated: false,
          source: 'captured',
          indexingStatus: 'fully_indexed',
          chunkCount: 1,
          embeddedChunkCount: 1,
          updatedAt: now,
        });

        const chunkId = `${id}#0`;
        chunks.push({
          id: chunkId,
          documentId: id,
          chunkIndex: 0,
          text: `${title}\n\n${text}`,
          tokenCount: 40,
          charStart: 0,
          charEnd: text.length,
        });

        const vec = scale === 100 ? realDocVectors[i % realDocVectors.length]! : deterministicScaleEmbed(`${title} ${text}`);
        embs.push({
          chunkId,
          documentId: id,
          model: scale === 100 ? 'Xenova/all-MiniLM-L6-v2' : 'synthetic-384d-scale',
          dimensions: 384,
          vector: vec.buffer as ArrayBuffer,
          createdAt: now,
        });

        for (const term of new Set(tokens)) {
          kwEntries.push({ term, documentId: id, tf: 2, titleTf: 1, docLength: tokens.length });
        }
      }

      await sDb.transaction('rw', [sDb.documents, sDb.chunks, sDb.embeddings, sDb.keywordIndex], async () => {
        await sDb.documents.bulkPut(docs);
        await sDb.chunks.bulkPut(chunks);
        await sDb.embeddings.bulkPut(embs);
        await sDb.keywordIndex.bulkPut(kwEntries);
      });
    }
    const ingestMs = Math.round(performance.now() - ingestStart);
    const cache = new VectorIndexCache();

    // Measure cold search (includes initial IndexedDB -> Float32Array vector cache load)
    const coldStart = performance.now();
    await executeHybridSearch(sDb, 'Kubernetes networking Calico', {
      vectorCache: cache,
      embedQuery: async () => queryVecs[0]!,
      now,
    });
    const coldRetrievalMs = Math.round((performance.now() - coldStart) * 100) / 100;

    // Warm queries
    const kwTimes: number[] = [];
    const vecTimes: number[] = [];
    const hybRetrievalTimes: number[] = [];
    const e2eTimes: number[] = [];

    for (let r = 0; r < 3; r++) {
      for (let qi = 0; qi < 5; qi++) {
        const q = sampleQueries[qi]!;
        const qv = queryVecs[qi]!;

        const t0 = performance.now();
        await searchBm25(sDb, q, scale);
        kwTimes.push(performance.now() - t0);

        const t1 = performance.now();
        await searchSemanticVectors(sDb, qv, { cache });
        vecTimes.push(performance.now() - t1);

        const t2 = performance.now();
        await executeHybridSearch(sDb, q, {
          vectorCache: cache,
          embedQuery: async () => qv,
          now,
        });
        hybRetrievalTimes.push(performance.now() - t2);

        if (r === 0) {
          const t3 = performance.now();
          await executeHybridSearch(sDb, q, {
            vectorCache: cache,
            embedQuery: async (txt) => (await embedViaOffscreen([txt]))[0]!,
            now,
          });
          e2eTimes.push(performance.now() - t3);
        }
      }
    }

    for (const arr of [kwTimes, vecTimes, hybRetrievalTimes, e2eTimes]) arr.sort((a, b) => a - b);

    const storageEst = await navigator.storage?.estimate?.();
    const mem = (performance as unknown as { memory?: { usedJSHeapSize: number; totalJSHeapSize: number } }).memory;
    await sDb.delete();

    scaleResults.push({
      docCount: scale,
      embeddingsType: scale === 100 ? 'real_all-MiniLM-L6-v2' : 'synthetic_384d_retrieval_scale',
      ingestMs,
      coldRetrievalMs,
      keywordWarmP50Ms: percentile(kwTimes, 50),
      keywordWarmP95Ms: percentile(kwTimes, 95),
      vectorWarmP50Ms: percentile(vecTimes, 50),
      vectorWarmP95Ms: percentile(vecTimes, 95),
      hybridRetrievalWarmP50Ms: percentile(hybRetrievalTimes, 50),
      hybridRetrievalWarmP95Ms: percentile(hybRetrievalTimes, 95),
      hybridEndToEndWarmP50Ms: percentile(e2eTimes, 50),
      hybridEndToEndWarmP95Ms: percentile(e2eTimes, 95),
      storageUsageMb: storageEst?.usage ? Math.round((storageEst.usage / (1024 * 1024)) * 100) / 100 : null,
      jsHeapUsedMb: mem ? Math.round((mem.usedJSHeapSize / (1024 * 1024)) * 100) / 100 : null,
    });
  }

  e2eLatencies100.sort((a, b) => a - b);
  retrievalLatencies100.sort((a, b) => a - b);

  return {
    backendLabel: options.label,
    modelStatus: warmupRes.data,
    modelInitMs,
    singleQueryEmbedP50Ms: percentile(singleQueryLatencies, 50),
    singleQueryEmbedP95Ms: percentile(singleQueryLatencies, 95),
    singleDocEmbedP50Ms: percentile(docEmbedTimes, 50),
    batch32DocsMs: batchMs,
    batchThroughputDocsPerSec: Math.round((32 / (batchMs / 1000)) * 10) / 10,
    corpus100IngestWithRealEmbedMs,
    retrieval100P50Ms: percentile(retrievalLatencies100, 50),
    retrieval100P95Ms: percentile(retrievalLatencies100, 95),
    endToEnd100P50Ms: percentile(e2eLatencies100, 50),
    endToEnd100P95Ms: percentile(e2eLatencies100, 95),
    relevanceSummary,
    scaleResults,
  };
}

(globalThis as unknown as { __runPhase2And3?: typeof runPhase2And3 }).__runPhase2And3 = runPhase2And3;

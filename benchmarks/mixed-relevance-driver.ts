import { MIXED_EVAL_DOCS, MIXED_EVAL_QUERIES, type MixedEvalQuery } from './mixed-relevance-corpus';
import { RewindRepository } from '../src/db/repository';
import { RewindDatabase } from '../src/db/schema';
import { searchBm25 } from '../src/search/bm25';
import { executeHybridSearch } from '../src/search/hybrid-search';
import { parseNaturalLanguageQuery } from '../src/search/query-parser';
import { fuseResultsRrf } from '../src/search/rrf';
import { tokenizeText } from '../src/search/tokenizer';
import { normalizeVector, searchSemanticVectors, VectorIndexCache } from '../src/search/vector';
import type { ChunkRecord, DocumentRecord } from '../src/types/domain';

async function embedViaOffscreen(
  texts: string[],
  modelId = 'Xenova/all-MiniLM-L6-v2',
  role: 'query' | 'passage' = 'passage',
): Promise<Float32Array[]> {
  const vectors: Float32Array[] = [];
  for (let i = 0; i < texts.length; i += 16) {
    const batch = texts.slice(i, i + 16);
    const rpc = (
      globalThis as unknown as {
        __swOffscreenRpc?: (msg: unknown) => Promise<{
          ok: boolean;
          data?: { vectors: number[][] };
          error?: string;
        }>;
      }
    ).__swOffscreenRpc;
    const res = await rpc!({
      type: 'OFFSCREEN_EMBED_TEXTS',
      texts: batch,
      modelId,
      role,
    });
    if (!res?.ok || !res.data) {
      throw new Error(res?.error ?? 'Offscreen embedding failed');
    }
    for (const arr of res.data.vectors) {
      vectors.push(normalizeVector(arr));
    }
  }
  return vectors;
}

function computeMetrics(items: Array<{ query: MixedEvalQuery; rankedIds: string[] }>) {
  let r1 = 0;
  let r3 = 0;
  let r5 = 0;
  let mrr = 0;
  for (const { query, rankedIds } of items) {
    const relSet = new Set(query.relevantIds);
    if (rankedIds.slice(0, 1).some((id) => relSet.has(id))) r1++;
    if (rankedIds.slice(0, 3).some((id) => relSet.has(id))) r3++;
    if (rankedIds.slice(0, 5).some((id) => relSet.has(id))) r5++;
    const idx = rankedIds.findIndex((id) => relSet.has(id));
    if (idx !== -1 && idx < 10) mrr += 1 / (idx + 1);
  }
  const n = Math.max(1, items.length);
  return {
    queries: n,
    recallAt1: Math.round((r1 / n) * 1000) / 10,
    recallAt3: Math.round((r3 / n) * 1000) / 10,
    recallAt5: Math.round((r5 / n) * 1000) / 10,
    mrr: Math.round((mrr / n) * 1000) / 1000,
  };
}

async function runMixedRelevanceEvaluation(modelId = 'Xenova/all-MiniLM-L6-v2') {
  const db = new RewindDatabase(`rewind-mixed-eval-${Date.now()}`);
  const repo = new RewindRepository(db);
  await repo.init();

  const now = Date.now();
  const DAY_MS = 86_400_000;
  const docByFixtureId = new Map<string, string>();
  const fixtureIdByDoc = new Map<string, string>();

  for (const item of MIXED_EVAL_DOCS) {
    let insertedId = '';
    for (let v = 0; v < item.visitCount; v++) {
      const res = await repo.upsertCapturedPage({
        normalizedUrl: item.url,
        domain: item.domain,
        title: item.title,
        description: item.description,
        text: item.text,
        categoryHint: item.category,
        originalCharCount: item.text.length,
        isTruncated: false,
        visitedAt: now - item.daysAgo * DAY_MS + v * 1000,
      });
      insertedId = res.documentId;
    }
    docByFixtureId.set(item.id, insertedId);
    fixtureIdByDoc.set(insertedId, item.id);
  }

  const allDocs = await db.documents.toArray();
  const docsById = new Map<string, DocumentRecord>(allDocs.map((d) => [d.id, d]));
  const allChunks = await db.chunks.toArray();
  const chunkTextById = new Map<string, string>(allChunks.map((c) => [c.id, c.text]));

  const chunkVectors = await embedViaOffscreen(
    allChunks.map((c: ChunkRecord) => c.text),
    modelId,
    'passage',
  );
  const byDoc = new Map<string, Array<{ chunkId: string; vector: Float32Array }>>();
  allChunks.forEach((c, idx) => {
    const arr = byDoc.get(c.documentId) ?? [];
    arr.push({ chunkId: c.id, vector: chunkVectors[idx]! });
    byDoc.set(c.documentId, arr);
  });
  for (const [docId, pairs] of byDoc.entries()) {
    await repo.saveChunkEmbeddings(docId, modelId, pairs);
  }

  const queryVecs = await embedViaOffscreen(
    MIXED_EVAL_QUERIES.map((q) => q.query),
    modelId,
    'query',
  );

  const kwOnly: Array<{ query: MixedEvalQuery; rankedIds: string[] }> = [];
  const partialEmbeddedHybrid: Array<{ query: MixedEvalQuery; rankedIds: string[] }> = [];
  const semOnly: Array<{ query: MixedEvalQuery; rankedIds: string[] }> = [];
  const hybridCalibrated: Array<{ query: MixedEvalQuery; rankedIds: string[] }> = [];

  const vectorCache = new VectorIndexCache();

  // Simulate RW-001 partial embedding coverage (~25% of docs embedded, e.g. recent distractors + 1st quarter)
  const partialEmbeddedDocIds = new Set(
    allDocs.filter((_, idx) => idx % 4 === 0).map((d) => d.id),
  );

  for (let i = 0; i < MIXED_EVAL_QUERIES.length; i++) {
    const q = MIXED_EVAL_QUERIES[i]!;
    const qVec = queryVecs[i]!;
    const parsed = parseNaturalLanguageQuery(q.query, now);
    const bm25Hits = await searchBm25(db, parsed.cleanedQuery, allDocs.length, { topK: 15 });
    const vecHits = await searchSemanticVectors(db, qVec, {
      cache: vectorCache,
      minScore: 0.12,
      modelId,
      topK: 15,
    });
    const partialSemHits = vecHits.filter((h) => partialEmbeddedDocIds.has(h.documentId));

    const hybRes = await executeHybridSearch(db, q.query, {
      vectorCache,
      modelId,
      now,
      limit: 10,
      embedQuery: async () => qVec,
    });

    const partialFused = fuseResultsRrf({
      keywordHits: bm25Hits,
      semanticHits: partialSemHits,
      documentsById: docsById,
      chunkTextById,
      queryTerms: Array.from(new Set(tokenizeText(parsed.cleanedQuery))),
      k: 60,
      now,
    });

    // Pure semantic via fuseResultsRrf without keyword hits for fair head-to-head
    const semFused = fuseResultsRrf({
      keywordHits: [],
      semanticHits: vecHits,
      documentsById: docsById,
      chunkTextById,
      queryTerms: Array.from(new Set(tokenizeText(parsed.cleanedQuery))),
      k: 60,
      now,
    });

    kwOnly.push({
      query: q,
      rankedIds: bm25Hits.map((h) => fixtureIdByDoc.get(h.documentId) ?? h.documentId),
    });
    partialEmbeddedHybrid.push({
      query: q,
      rankedIds: partialFused.map((h) => fixtureIdByDoc.get(h.document.id) ?? h.document.id),
    });
    semOnly.push({
      query: q,
      rankedIds: semFused.map((h) => fixtureIdByDoc.get(h.document.id) ?? h.document.id),
    });
    hybridCalibrated.push({
      query: q,
      rankedIds: hybRes.results.map((h) => fixtureIdByDoc.get(h.document.id) ?? h.document.id),
    });
  }

  const perQueryMisses = hybridCalibrated
    .filter(({ query, rankedIds }) => !query.relevantIds.includes(rankedIds[0] ?? ''))
    .map(({ query, rankedIds }) => ({
      id: query.id,
      query: query.query,
      expected: query.relevantIds,
      actualTop3: rankedIds.slice(0, 3),
    }));

  await db.delete();
  return {
    modelId,
    documentCount: MIXED_EVAL_DOCS.length,
    chunkCount: allChunks.length,
    queryCount: MIXED_EVAL_QUERIES.length,
    metrics: {
      keywordOnly: computeMetrics(kwOnly),
      partialEmbedded25PctHybrid: computeMetrics(partialEmbeddedHybrid),
      semanticOnly: computeMetrics(semOnly),
      hybridCalibrated: computeMetrics(hybridCalibrated),
    },
    top1Misses: perQueryMisses,
  };
}

(globalThis as unknown as { __runMixedRelevanceEvaluation: typeof runMixedRelevanceEvaluation }).__runMixedRelevanceEvaluation =
  runMixedRelevanceEvaluation;

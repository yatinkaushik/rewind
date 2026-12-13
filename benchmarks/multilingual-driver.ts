import { EXPANDED_MULTILINGUAL_CORPUS, MULTILINGUAL_EVAL_QUERIES } from './multilingual-corpus';
import { REAL_EVAL_QUERIES } from './real-corpus';
import { RewindRepository } from '../src/db/repository';
import { RewindDatabase } from '../src/db/schema';
import { executeHybridSearch } from '../src/search/hybrid-search';
import { parseNaturalLanguageQuery } from '../src/search/query-parser';
import { searchBm25 } from '../src/search/bm25';
import { searchSemanticVectors, VectorIndexCache } from '../src/search/vector';

async function sendOffscreenViaBridge(msg: unknown) {
  const bridge = (globalThis as unknown as { __swOffscreenRpc?: (m: unknown) => Promise<unknown> })
    .__swOffscreenRpc;
  if (typeof bridge === 'function') {
    return bridge(msg);
  }
  return chrome.runtime.sendMessage(msg);
}

async function embedViaOffscreen(
  texts: string[],
  modelId: string,
  role: 'query' | 'passage',
): Promise<Float32Array[]> {
  const vectors: Float32Array[] = [];
  for (let i = 0; i < texts.length; i += 16) {
    const batch = texts.slice(i, i + 16);
    const res = (await sendOffscreenViaBridge({
      type: 'OFFSCREEN_EMBED_TEXTS',
      texts: batch,
      modelId,
      role,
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

function computeRecallMrr(items: Array<{ relevantIds: string[]; rankedIds: string[] }>) {
  let r1 = 0;
  let r5 = 0;
  let r10 = 0;
  let mrr = 0;
  let ndcg5 = 0;

  for (const item of items) {
    const rel = new Set(item.relevantIds);
    if (rel.size === 0) continue;
    if (item.rankedIds.slice(0, 1).some((id) => rel.has(id))) r1++;
    if (item.rankedIds.slice(0, 5).some((id) => rel.has(id))) r5++;
    if (item.rankedIds.slice(0, 10).some((id) => rel.has(id))) r10++;
    const idx = item.rankedIds.findIndex((id) => rel.has(id));
    if (idx !== -1 && idx < 10) mrr += 1 / (idx + 1);

    let dcg = 0;
    item.rankedIds.slice(0, 5).forEach((id, k) => {
      if (rel.has(id)) dcg += 1 / Math.log2(k + 2);
    });
    let idcg = 0;
    for (let k = 0; k < Math.min(rel.size, 5); k++) idcg += 1 / Math.log2(k + 2);
    ndcg5 += idcg > 0 ? dcg / idcg : 0;
  }

  const n = Math.max(1, items.length);
  return {
    queries: n,
    recallAt1: Math.round((r1 / n) * 1000) / 10,
    recallAt5: Math.round((r5 / n) * 1000) / 10,
    recallAt10: Math.round((r10 / n) * 1000) / 10,
    mrr: Math.round((mrr / n) * 1000) / 1000,
    ndcgAt5: Math.round((ndcg5 / n) * 1000) / 1000,
  };
}

async function runMultilingualEval(modelId: string) {
  const now = Date.now();
  // Ensure offscreen document exists via background RPC before initializing model
  await chrome.runtime.sendMessage({ type: 'SWITCH_EMBEDDING_MODEL', modelId });
  const initStart = performance.now();
  const initRes = (await sendOffscreenViaBridge({
    type: 'OFFSCREEN_INIT_EMBEDDER',
    modelId,
  })) as { ok: boolean; data?: { backend: string; state: string }; error?: string };
  const initMs = Math.round(performance.now() - initStart);
  if (!initRes?.ok) {
    throw new Error(`Model ${modelId} failed to init: ${initRes?.error}`);
  }

  const db = new RewindDatabase(`rewind-ml-eval-${modelId.replace(/[^a-z0-9]/gi, '_')}`);
  await db.delete();
  await db.open();
  const repo = new RewindRepository(db);
  await repo.init();

  const docIdToCorpusId = new Map<string, string>();
  const chunkTexts: string[] = [];
  const docIds: string[] = [];

  for (const item of EXPANDED_MULTILINGUAL_CORPUS) {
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
    docIdToCorpusId.set(up.documentId, item.id);
    const chunks = await db.chunks.where('documentId').equals(up.documentId).sortBy('chunkIndex');
    chunkTexts.push(chunks[0]?.text ?? `${item.title}\n\n${item.text}`);
    docIds.push(up.documentId);
  }

  const embedDocsStart = performance.now();
  const passageVecs = await embedViaOffscreen(chunkTexts, modelId, 'passage');
  const embedAllDocsMs = Math.round(performance.now() - embedDocsStart);

  for (let i = 0; i < docIds.length; i++) {
    const docId = docIds[i]!;
    const chunks = await db.chunks.where('documentId').equals(docId).sortBy('chunkIndex');
    await repo.saveChunkEmbeddings(docId, modelId, [{ chunkId: chunks[0]!.id, vector: passageVecs[i]! }]);
  }

  const vectorCache = new VectorIndexCache();
  await vectorCache.getAll(db);

  // Measure multilingual queries (34 queries: 24 primary + 10 held-out)
  const mlTexts = MULTILINGUAL_EVAL_QUERIES.map((q) => parseNaturalLanguageQuery(q.query, now).cleanedQuery);
  const mlEmbedStart = performance.now();
  const mlVecs = await embedViaOffscreen(mlTexts, modelId, 'query');
  const avgQueryEmbedMs = Math.round(((performance.now() - mlEmbedStart) / mlTexts.length) * 10) / 10;

  const mlKw: Array<{ relevantIds: string[]; rankedIds: string[] }> = [];
  const mlSem: Array<{ relevantIds: string[]; rankedIds: string[] }> = [];
  const mlHyb: Array<{ relevantIds: string[]; rankedIds: string[]; split: string; kind: string; query: string }> = [];

  for (let i = 0; i < MULTILINGUAL_EVAL_QUERIES.length; i++) {
    const q = MULTILINGUAL_EVAL_QUERIES[i]!;
    const qv = mlVecs[i]!;

    const kw = await searchBm25(db, q.query, EXPANDED_MULTILINGUAL_CORPUS.length);
    mlKw.push({
      relevantIds: q.relevantIds,
      rankedIds: kw.map((h) => docIdToCorpusId.get(h.documentId) ?? h.documentId),
    });

    const sem = await searchSemanticVectors(db, qv, { cache: vectorCache, minScore: 0.0, modelId });
    mlSem.push({
      relevantIds: q.relevantIds,
      rankedIds: sem.map((h) => docIdToCorpusId.get(h.documentId) ?? h.documentId),
    });

    const hyb = await executeHybridSearch(db, q.query, {
      vectorCache,
      modelId,
      embedQuery: async () => qv,
      limit: 10,
      now,
    });
    mlHyb.push({
      relevantIds: q.relevantIds,
      rankedIds: hyb.results.map((r) => docIdToCorpusId.get(r.document.id) ?? r.document.id),
      split: q.split,
      kind: q.kind,
      query: q.query,
    });
  }

  // Also check English regression on 20 representative English primary+held-out queries
  const enQueries = REAL_EVAL_QUERIES.filter((q) => q.relevantIds.length > 0 && q.kind !== 'multilingual').slice(0, 25);
  const enTexts = enQueries.map((q) => parseNaturalLanguageQuery(q.query, now).cleanedQuery);
  const enVecs = await embedViaOffscreen(enTexts, modelId, 'query');
  const enHyb: Array<{ relevantIds: string[]; rankedIds: string[] }> = [];

  for (let i = 0; i < enQueries.length; i++) {
    const q = enQueries[i]!;
    const hyb = await executeHybridSearch(db, q.query, {
      vectorCache,
      modelId,
      embedQuery: async () => enVecs[i]!,
      limit: 10,
      now,
    });
    enHyb.push({
      relevantIds: q.relevantIds,
      rankedIds: hyb.results.map((r) => docIdToCorpusId.get(r.document.id) ?? r.document.id),
    });
  }

  const misses = mlHyb
    .filter((m) => !m.rankedIds.slice(0, 5).some((id) => m.relevantIds.includes(id)))
    .map((m) => ({ query: m.query, kind: m.kind, expected: m.relevantIds, gotTop3: m.rankedIds.slice(0, 3) }));

  await db.delete();

  return {
    modelId,
    backend: initRes.data?.backend,
    initMs,
    embed108DocsMs: embedAllDocsMs,
    avgQueryEmbedMs,
    multilingualOverall: {
      keywordOnly: computeRecallMrr(mlKw),
      semanticOnly: computeRecallMrr(mlSem),
      hybridRrf: computeRecallMrr(mlHyb),
    },
    multilingualHeldOut: computeRecallMrr(mlHyb.filter((x) => x.split === 'held_out')),
    english25SampleHybrid: computeRecallMrr(enHyb),
    top5Misses: misses,
  };
}

(globalThis as unknown as { __runMultilingualEval?: typeof runMultilingualEval }).__runMultilingualEval =
  runMultilingualEval;

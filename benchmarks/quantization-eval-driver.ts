import { EXPANDED_MULTILINGUAL_CORPUS, MULTILINGUAL_EVAL_QUERIES } from './multilingual-corpus';
import { REAL_EVAL_CORPUS, REAL_EVAL_QUERIES } from './real-corpus';
import { RewindRepository } from '../src/db/repository';
import { RewindDatabase } from '../src/db/schema';
import { parseNaturalLanguageQuery } from '../src/search/query-parser';
import { searchSemanticVectors, VectorIndexCache } from '../src/search/vector';

async function embedViaOffscreen(
  texts: string[],
  modelId: string,
  role: 'query' | 'passage',
): Promise<Float32Array[]> {
  const vectors: Float32Array[] = [];
  for (let i = 0; i < texts.length; i += 16) {
    const batch = texts.slice(i, i + 16);
    const res = (await (
      globalThis as unknown as { __swOffscreenRpc: (m: unknown) => Promise<unknown> }
    ).__swOffscreenRpc({
      type: 'OFFSCREEN_EMBED_TEXTS',
      texts: batch,
      modelId,
      role,
    })) as { ok: boolean; data?: { vectors: number[][] }; error?: string };
    if (!res?.ok || !res.data) throw new Error(res?.error ?? 'Embedding failed');
    for (const arr of res.data.vectors) vectors.push(new Float32Array(arr));
  }
  return vectors;
}

function evalMetrics(rows: Array<{ relevantIds: string[]; rankedIds: string[] }>) {
  let r1 = 0;
  let r5 = 0;
  let r10 = 0;
  let mrr = 0;
  for (const item of rows) {
    const rel = new Set(item.relevantIds);
    if (rel.size === 0) continue;
    if (item.rankedIds.slice(0, 1).some((id) => rel.has(id))) r1++;
    if (item.rankedIds.slice(0, 5).some((id) => rel.has(id))) r5++;
    if (item.rankedIds.slice(0, 10).some((id) => rel.has(id))) r10++;
    const idx = item.rankedIds.findIndex((id) => rel.has(id));
    if (idx !== -1 && idx < 10) mrr += 1 / (idx + 1);
  }
  const n = Math.max(1, rows.length);
  return {
    queries: n,
    recallAt1: Math.round((r1 / n) * 1000) / 10,
    recallAt5: Math.round((r5 / n) * 1000) / 10,
    recallAt10: Math.round((r10 / n) * 1000) / 10,
    mrr: Math.round((mrr / n) * 1000) / 1000,
  };
}

async function runQuantizationRelevanceEval() {
  const results = [];
  const configs = [
    {
      modelId: 'Xenova/all-MiniLM-L6-v2',
      corpus: REAL_EVAL_CORPUS,
      queries: REAL_EVAL_QUERIES.filter((q) => q.relevantIds.length > 0 && q.kind !== 'multilingual'),
    },
    {
      modelId: 'Xenova/multilingual-e5-small',
      corpus: EXPANDED_MULTILINGUAL_CORPUS,
      queries: MULTILINGUAL_EVAL_QUERIES,
    },
  ];

  for (const cfg of configs) {
    await chrome.runtime.sendMessage({ type: 'SWITCH_EMBEDDING_MODEL', modelId: cfg.modelId });
    await (
      globalThis as unknown as { __swOffscreenRpc: (m: unknown) => Promise<unknown> }
    ).__swOffscreenRpc({ type: 'OFFSCREEN_INIT_EMBEDDER', modelId: cfg.modelId });

    const db = new RewindDatabase(`rewind-qeval-${cfg.modelId.replace(/[^a-z0-9]/gi, '_')}`);
    await db.delete();
    await db.open();
    const repo = new RewindRepository(db);
    await repo.init();

    const docIds: string[] = [];
    const docIdToCorpus = new Map<string, string>();
    const chunkTexts: string[] = [];
    const now = Date.now();

    for (const item of cfg.corpus) {
      const up = await repo.upsertCapturedPage({
        normalizedUrl: item.url,
        domain: item.domain,
        title: item.title,
        description: item.text.slice(0, 100),
        text: item.text,
        originalCharCount: item.text.length,
        isTruncated: false,
        visitedAt: now - item.daysAgo * 86_400_000,
      });
      docIds.push(up.documentId);
      docIdToCorpus.set(up.documentId, item.id);
      const chunks = await db.chunks.where('documentId').equals(up.documentId).sortBy('chunkIndex');
      chunkTexts.push(chunks[0]?.text ?? `${item.title}\n${item.text}`);
    }

    const passageVecs = await embedViaOffscreen(chunkTexts, cfg.modelId, 'passage');
    for (let i = 0; i < docIds.length; i++) {
      const chunks = await db.chunks.where('documentId').equals(docIds[i]!).sortBy('chunkIndex');
      await repo.saveChunkEmbeddings(docIds[i]!, cfg.modelId, [
        { chunkId: chunks[0]!.id, vector: passageVecs[i]! },
      ]);
    }

    const cache = new VectorIndexCache();
    await cache.getPacked(db);

    const qTexts = cfg.queries.map((q) => parseNaturalLanguageQuery(q.query, now).cleanedQuery);
    const qVecs = await embedViaOffscreen(qTexts, cfg.modelId, 'query');

    const float32Rows: Array<{ relevantIds: string[]; rankedIds: string[] }> = [];
    const int8Rows: Array<{ relevantIds: string[]; rankedIds: string[] }> = [];
    const int8RerankRows: Array<{ relevantIds: string[]; rankedIds: string[] }> = [];
    let top5OverlapTotal = 0;

    for (let i = 0; i < cfg.queries.length; i++) {
      const rel = cfg.queries[i]!.relevantIds;
      const qv = qVecs[i]!;

      const f32 = await searchSemanticVectors(db, qv, {
        minScore: 0.0,
        modelId: cfg.modelId,
      });
      const i8 = await searchSemanticVectors(db, qv, {
        cache,
        minScore: 0.0,
        modelId: cfg.modelId,
      });
      const rerank = await searchSemanticVectors(db, qv, {
        cache,
        minScore: 0.0,
        modelId: cfg.modelId,
        exactFloat32RerankTopK: 20,
      });

      const mapIds = (arr: typeof f32) => arr.map((h) => docIdToCorpus.get(h.documentId) ?? h.documentId);
      const fTop5 = new Set(mapIds(f32).slice(0, 5));
      const iTop5 = mapIds(i8).slice(0, 5);
      const shared = iTop5.filter((id) => fTop5.has(id)).length;
      top5OverlapTotal += shared / Math.max(1, Math.min(5, fTop5.size));

      float32Rows.push({ relevantIds: rel, rankedIds: mapIds(f32) });
      int8Rows.push({ relevantIds: rel, rankedIds: iTop5.concat(mapIds(i8).slice(5)) });
      int8RerankRows.push({ relevantIds: rel, rankedIds: mapIds(rerank) });
    }

    const floatBytes = passageVecs.length * 384 * 4;
    const int8PackedBytes = cache.getEstimatedHeapBytes();
    await db.delete();

    results.push({
      modelId: cfg.modelId,
      docs: cfg.corpus.length,
      float32Bytes: floatBytes,
      packedInt8HeapBytes: int8PackedBytes,
      top5AgreementPercent: Math.round((top5OverlapTotal / Math.max(1, cfg.queries.length)) * 1000) / 10,
      float32Baseline: evalMetrics(float32Rows),
      int8Packed: evalMetrics(int8Rows),
      int8PlusFloat32Rerank: evalMetrics(int8RerankRows),
    });
  }
  return results;
}

(
  globalThis as unknown as { __runQuantEval?: typeof runQuantizationRelevanceEval }
).__runQuantEval = runQuantizationRelevanceEval;

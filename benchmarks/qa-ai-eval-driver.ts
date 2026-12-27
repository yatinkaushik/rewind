import { QA_120_CORPUS, QA_EVAL_QUERIES, type QaEvalQuery } from './qa-corpus-120';
import { getEmbeddingModelSpec } from '../src/ai/constants';
import { boundConversationHistory, resolveFollowUpQuery } from '../src/ai/conversation-context';
import { synthesizeExtractiveAnswer } from '../src/ai/extractive-qa';
import { RewindRepository } from '../src/db/repository';
import { RewindDatabase } from '../src/db/schema';
import { executeHybridSearch } from '../src/search/hybrid-search';
import { VectorIndexCache } from '../src/search/vector';
import type { ChatMessageRecord, DocumentRecord } from '../src/types/domain';

async function embedViaOffscreen(
  texts: string[],
  modelId: string,
  role: 'query' | 'passage' = 'passage',
): Promise<Float32Array[]> {
  const vectors: Float32Array[] = [];
  const rpc = (
    globalThis as unknown as {
      __swOffscreenRpc: (msg: unknown) => Promise<{
        ok: boolean;
        data?: { vectors: number[][] };
        error?: string;
      }>;
    }
  ).__swOffscreenRpc;

  for (let i = 0; i < texts.length; i += 16) {
    const batch = texts.slice(i, i + 16);
    const res = await rpc({
      type: 'OFFSCREEN_EMBED_TEXTS',
      texts: batch,
      modelId,
      role,
    });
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
  return Math.round(sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]! * 100) / 100;
}

function scoreIr(items: Array<{ query: QaEvalQuery; rankedIds: string[] }>) {
  let r1 = 0;
  let r3 = 0;
  let r5 = 0;
  let mrr = 0;
  let ndcg5 = 0;
  const nonZero = items.filter((i) => i.query.relevantIds.length > 0);
  for (const { query, rankedIds } of nonZero) {
    const relSet = new Set(query.relevantIds);
    if (rankedIds.slice(0, 1).some((id) => relSet.has(id))) r1++;
    if (rankedIds.slice(0, 3).some((id) => relSet.has(id))) r3++;
    if (rankedIds.slice(0, 5).some((id) => relSet.has(id))) r5++;
    const idx = rankedIds.findIndex((id) => relSet.has(id));
    if (idx !== -1 && idx < 10) mrr += 1 / (idx + 1);

    let dcg = 0;
    rankedIds.slice(0, 5).forEach((id, k) => {
      if (relSet.has(id)) dcg += 1 / Math.log2(k + 2);
    });
    const ideal = Math.min(relSet.size, 5);
    let idcg = 0;
    for (let k = 0; k < ideal; k++) idcg += 1 / Math.log2(k + 2);
    ndcg5 += idcg > 0 ? dcg / idcg : 0;
  }
  const n = Math.max(1, nonZero.length);
  return {
    queries: nonZero.length,
    recallAt1: Math.round((r1 / n) * 1000) / 10,
    recallAt3: Math.round((r3 / n) * 1000) / 10,
    recallAt5: Math.round((r5 / n) * 1000) / 10,
    mrr: Math.round((mrr / n) * 1000) / 1000,
    ndcgAt5: Math.round((ndcg5 / n) * 1000) / 1000,
  };
}

async function runQaModelEvaluation(modelId: string) {
  const initStart = performance.now();
  const swRpc = (
    globalThis as unknown as {
      __swOffscreenRpc: (msg: unknown) => Promise<{ ok: boolean; data?: unknown; error?: string }>;
    }
  ).__swOffscreenRpc;

  await swRpc({ type: 'OFFSCREEN_INIT_EMBEDDER', modelId });
  const coldInitMs = Math.round((performance.now() - initStart) * 100) / 100;

  const warmInitStart = performance.now();
  await swRpc({ type: 'OFFSCREEN_INIT_EMBEDDER', modelId });
  const warmInitMs = Math.round((performance.now() - warmInitStart) * 100) / 100;

  const db = new RewindDatabase(`rewind-qa-eval-${modelId.replace(/[^a-z0-9]/gi, '_')}-${Date.now()}`);
  const repo = new RewindRepository(db);
  await repo.init();
  await repo.updateSettings({ embeddingModel: modelId });

  const now = Date.now();
  const DAY_MS = 86_400_000;
  const fixtureIdByDocId = new Map<string, string>();
  const docIdByFixtureId = new Map<string, string>();

  for (const doc of QA_120_CORPUS) {
    let docId = '';
    const visits = doc.visitCount ?? 1;
    for (let v = 0; v < visits; v++) {
      const res = await repo.upsertCapturedPage({
        normalizedUrl: doc.url,
        domain: doc.domain,
        title: doc.title,
        description: doc.text.slice(0, 140),
        text: doc.text,
        categoryHint: doc.category,
        originalCharCount: doc.text.length,
        isTruncated: false,
        visitedAt: now - doc.daysAgo * DAY_MS + v * 1000,
      });
      docId = res.documentId;
    }
    fixtureIdByDocId.set(docId, doc.id);
    docIdByFixtureId.set(doc.id, docId);
  }

  const allChunks = await db.chunks.toArray();
  const embedStart = performance.now();
  const chunkVecs = await embedViaOffscreen(
    allChunks.map((c) => c.text),
    modelId,
    'passage',
  );
  const embedAllMs = Math.round((performance.now() - embedStart) * 100) / 100;

  const byDoc = new Map<string, Array<{ chunkId: string; vector: Float32Array }>>();
  allChunks.forEach((c, idx) => {
    const arr = byDoc.get(c.documentId) ?? [];
    arr.push({ chunkId: c.id, vector: chunkVecs[idx]! });
    byDoc.set(c.documentId, arr);
  });
  for (const [docId, pairs] of byDoc.entries()) {
    await repo.saveChunkEmbeddings(docId, modelId, pairs);
  }

  const vectorCache = new VectorIndexCache();
  const evalRows: Array<{ query: QaEvalQuery; rankedIds: string[] }> = [];
  const zeroResultDetails: Array<{ id: string; query: string; hits: Array<{ id: string; score: number; keywordScore: number; semanticScore: number }> }> = [];
  const embedQueryLatencies: number[] = [];
  const e2eSearchLatencies: number[] = [];
  let falsePositives = 0;
  let zeroQueries = 0;

  for (const q of QA_EVAL_QUERIES) {
    const e2eStart = performance.now();
    const res = await executeHybridSearch(db, q.query, {
      vectorCache,
      modelId,
      now,
      limit: 10,
      embedQuery: async (queryText) => {
        const qt0 = performance.now();
        const [v] = await embedViaOffscreen([queryText], modelId, 'query');
        embedQueryLatencies.push(performance.now() - qt0);
        return v ?? null;
      },
    });
    e2eSearchLatencies.push(performance.now() - e2eStart);

    const rankedIds = res.results.map((r) => fixtureIdByDocId.get(r.document.id) ?? r.document.id);
    if (q.kind === 'zero_result') {
      zeroQueries++;
      if (rankedIds.length > 0) {
        falsePositives++;
        zeroResultDetails.push({
          id: q.id,
          query: q.query,
          hits: res.results.slice(0, 3).map((r) => ({
            id: fixtureIdByDocId.get(r.document.id) ?? r.document.id,
            score: Math.round(r.score * 10000) / 10000,
            keywordScore: Math.round(r.keywordScore * 1000) / 1000,
            semanticScore: Math.round(r.semanticScore * 1000) / 1000,
          })),
        });
      }
    } else {
      evalRows.push({ query: q, rankedIds });
    }
  }

  // Ask AI Phase 6 regression tests (using the same real-embedded 120-doc database)
  const askQuestions = [
    'Who created Python and why did he step down as its leader?',
    'What is the relationship between Albert Einstein and black holes?',
    'What makes Bengaluru an important technology hub in India?',
    'What is the difference between machine learning and traditional programming?',
    'What is CricArena and how does its IPL auction game work?',
  ];

  const askResults: Array<{
    question: string;
    insufficientEvidence: boolean;
    citedTitles: string[];
    answer: string;
  }> = [];

  const priorMsgs: ChatMessageRecord[] = [];
  for (let idx = 0; idx < askQuestions.length; idx++) {
    const question = askQuestions[idx]!;
    const searchRes = await executeHybridSearch(db, question, {
      vectorCache,
      modelId,
      now,
      limit: 8,
      embedQuery: async (qt) => (await embedViaOffscreen([qt], modelId, 'query'))[0] ?? null,
    });
    const out = synthesizeExtractiveAnswer({
      question,
      retrievedResults: searchRes.results,
    });
    askResults.push({
      question,
      insufficientEvidence: out.insufficientEvidence,
      citedTitles: out.citations.map((c) => c.title),
      answer: out.answer,
    });
    if (idx === 0) {
      priorMsgs.push(
        {
          id: 'u1',
          conversationId: 'c1',
          role: 'user',
          content: question,
          mode: 'local_extractive',
          citations: [],
          createdAt: now,
        },
        {
          id: 'a1',
          conversationId: 'c1',
          role: 'assistant',
          content: out.answer,
          mode: 'local_extractive',
          citations: out.citations,
          createdAt: now + 1,
        },
      );
    }
  }

  // Topic-switching follow-up test right after asking about Python:
  const topicSwitchQ = 'What is CricArena?';
  const resolvedSwitch = resolveFollowUpQuery(topicSwitchQ, boundConversationHistory(priorMsgs, 8));
  const switchSearch = await executeHybridSearch(db, resolvedSwitch.retrievalQuery, {
    vectorCache,
    modelId,
    now,
    limit: 6,
    embedQuery: async (qt) => (await embedViaOffscreen([qt], modelId, 'query'))[0] ?? null,
  });
  let switchCandidates = switchSearch.results;
  if (resolvedSwitch.preferredDocumentIds.length > 0) {
    const extra = (await db.documents.bulkGet(resolvedSwitch.preferredDocumentIds)).filter(Boolean) as DocumentRecord[];
    switchCandidates = [
      ...extra.map((d) => ({
        document: d,
        score: 1,
        keywordScore: 0.5,
        semanticScore: 0.5,
        snippet: d.text.slice(0, 220),
        matchedTerms: [],
        matchSource: 'keyword' as const,
      })),
      ...switchCandidates,
    ];
  }
  const switchAnswer = synthesizeExtractiveAnswer({
    question: topicSwitchQ,
    retrievedResults: switchCandidates,
    preferredDocumentIds: resolvedSwitch.preferredDocumentIds,
    resolvedReferenceLabel: resolvedSwitch.resolvedReferenceLabel,
  });

  // Unanswerable / insufficient-evidence question
  const unknownQ = 'What is the internal project Zeus quantum compiler budget?';
  const unknownSearch = await executeHybridSearch(db, unknownQ, {
    vectorCache,
    modelId,
    now,
    limit: 6,
    embedQuery: async (qt) => (await embedViaOffscreen([qt], modelId, 'query'))[0] ?? null,
  });
  const unknownAnswer = synthesizeExtractiveAnswer({
    question: unknownQ,
    retrievedResults: unknownSearch.results,
  });

  const sortedQuery = [...embedQueryLatencies].sort((a, b) => a - b);
  const sortedE2E = [...e2eSearchLatencies].sort((a, b) => a - b);
  const spec = getEmbeddingModelSpec(modelId);
  const mem = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;

  const englishRows = evalRows.filter((r) => r.query.languageBucket === 'english');
  const hindiHinglishRows = evalRows.filter((r) => r.query.languageBucket !== 'english');
  const heldOutRows = evalRows.filter((r) => r.query.split === 'held_out');
  const misses = evalRows
    .filter((r) => !r.query.relevantIds.includes(r.rankedIds[0] ?? ''))
    .map((r) => ({
      id: r.query.id,
      query: r.query.query,
      bucket: r.query.languageBucket,
      expected: r.query.relevantIds,
      top3: r.rankedIds.slice(0, 3),
    }));

  await db.delete();
  return {
    modelId,
    spec: {
      dimensions: spec.dimensions,
      license: spec.license,
      approxDownloadMb: spec.approxDownloadMb,
      maxTokens: spec.maxTokens,
    },
    corpusDocs: QA_120_CORPUS.length,
    totalChunks: allChunks.length,
    timings: {
      coldInitMs,
      warmInitMs,
      embedAllChunksMs: embedAllMs,
      queryEmbedP50Ms: percentile(sortedQuery, 50),
      queryEmbedP95Ms: percentile(sortedQuery, 95),
      e2eSearchP50Ms: percentile(sortedE2E, 50),
      e2eSearchP95Ms: percentile(sortedE2E, 95),
    },
    jsHeapMb: mem ? Math.round((mem.usedJSHeapSize / (1024 * 1024)) * 100) / 100 : null,
    ir: {
      overall: scoreIr(evalRows),
      english: scoreIr(englishRows),
      hindiHinglish: scoreIr(hindiHinglishRows),
      heldOut: scoreIr(heldOutRows),
      falsePositives,
      zeroQueries,
      zeroResultDetails,
    },
    misses,
    askAi: {
      fiveQuestions: askResults,
      topicSwitchFollowUp: {
        question: topicSwitchQ,
        resolvedAsFollowUp: resolvedSwitch.isFollowUp,
        retrievalQuery: resolvedSwitch.retrievalQuery,
        citedTitles: switchAnswer.citations.map((c) => c.title),
        answer: switchAnswer.answer,
      },
      unknownInsufficientCheck: {
        question: unknownQ,
        insufficientEvidence: unknownAnswer.insufficientEvidence,
        citedTitles: unknownAnswer.citations.map((c) => c.title),
        answer: unknownAnswer.answer,
      },
    },
  };
}

(globalThis as unknown as { __runQaModelEvaluation: typeof runQaModelEvaluation }).__runQaModelEvaluation =
  runQaModelEvaluation;

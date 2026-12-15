import { EXPANDED_MULTILINGUAL_CORPUS } from './multilingual-corpus';
import { RewindRepository } from '../src/db/repository';
import { RewindDatabase } from '../src/db/schema';
import { executeHybridSearch } from '../src/search/hybrid-search';
import { parseNaturalLanguageQuery } from '../src/search/query-parser';
import { VectorIndexCache } from '../src/search/vector';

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

interface HeldOutQuery {
  id: string;
  query: string;
  relevantIds: string[];
  kind:
    | 'en_exact'
    | 'en_semantic'
    | 'hindi'
    | 'hinglish'
    | 'temporal'
    | 'filter_domain_neg'
    | 'pdf_filter'
    | 'collection_scoped'
    | 'ambiguous';
  collectionScoped?: boolean;
}

const HELD_OUT_QUERIES: HeldOutQuery[] = [
  { id: 'ho01', query: 'oauth2 authorization pkce browser security', relevantIds: ['doc_oauth_pkce'], kind: 'en_exact' },
  { id: 'ho02', query: 'rust borrow checker lifetimes memory safety', relevantIds: ['doc_rust_lifetimes'], kind: 'en_exact' },
  { id: 'ho03', query: 'int8 scalar vector compression cosine similarity', relevantIds: ['edu_quantization_int8'], kind: 'en_semantic' },
  { id: 'ho04', query: 'avoid conflict when syncing offline collaborative notes', relevantIds: ['edu_crdt_sync'], kind: 'en_semantic' },
  { id: 'ho05', query: 'saving income tax under Indian mutual fund ELSS rules', relevantIds: ['gen_tax_80c'], kind: 'en_semantic' },
  { id: 'ho06', query: 'grinding coffee beans espresso burr dial in', relevantIds: ['prod_espresso_grinder', 'gen_pourover_coffee'], kind: 'en_semantic' },
  { id: 'ho07', query: 'high altitude oxygen acclimatization road trip safety', relevantIds: ['trv_ladakh_acclimatize'], kind: 'en_semantic' },
  { id: 'ho08', query: 'in-memory cache key eviction policies least recently used', relevantIds: ['doc_redis_eviction'], kind: 'en_semantic' },
  { id: 'ho09', query: 'अंतरिक्ष में भारत का सैटेलाइट प्रक्षेपण', relevantIds: ['news_isro_orbit'], kind: 'hindi' },
  { id: 'ho10', query: 'इनकम टैक्स बचाने के लिए 80C निवेश विकल्प', relevantIds: ['gen_tax_80c'], kind: 'hindi' },
  { id: 'ho11', query: 'घर पर फिल्टर कॉफी बनाने का तापमान और तरीका', relevantIds: ['gen_pourover_coffee'], kind: 'hindi' },
  { id: 'ho12', query: 'मेमोरी की बचत के लिए वेक्टर को 8-बिट में बदलना', relevantIds: ['edu_quantization_int8'], kind: 'hindi' },
  { id: 'ho13', query: 'ladakh trip par altitude sickness se bachne ke upay', relevantIds: ['trv_ladakh_acclimatize'], kind: 'hinglish' },
  { id: 'ho14', query: 'cybersecurity mein oauth pkce flow kaise kaam karta hai', relevantIds: ['doc_oauth_pkce'], kind: 'hinglish' },
  { id: 'ho15', query: 'postgresql vacuum bloat clean karne ka tareeka', relevantIds: ['doc_pg_vacuum'], kind: 'hinglish' },
  { id: 'ho16', query: 'kal wali internship jo Pune mein hai', relevantIds: ['hi_doc_internship_priya'], kind: 'temporal' },
  { id: 'ho17', query: 'last week memory about kubernetes cluster traffic', relevantIds: ['doc_k8s_net'], kind: 'temporal' },
  { id: 'ho18', query: 'kubernetes -techhindi.example.in -mirror-k8s.example.org', relevantIds: ['doc_k8s_net'], kind: 'filter_domain_neg' },
  { id: 'ho19', query: 'type:pdf architecture review', relevantIds: ['ho_pdf_arch'], kind: 'pdf_filter' },
  { id: 'ho20', query: 'latency caching systems', relevantIds: ['doc_redis_eviction'], kind: 'collection_scoped', collectionScoped: true },
  { id: 'ho21', query: 'charging', relevantIds: ['news_ev_charging'], kind: 'ambiguous' },
  { id: 'ho22', query: 'jacket', relevantIds: ['prod_black_jacket_1799', 'prod_leather_jacket_5499'], kind: 'ambiguous' },
];

const NO_RESULT_QUERIES = [
  'xylophone baroque concerto harpsichord 1741',
  'superconducting tokamak plasma magnet confinement',
  'antarctic emperor penguin census 1984',
  'zxcvbnmqwertyuiop998877',
];

function computeMetrics(items: Array<{ relevantIds: string[]; rankedIds: string[] }>) {
  let r1 = 0;
  let r5 = 0;
  let mrr = 0;
  let ndcg5 = 0;

  for (const item of items) {
    const rel = new Set(item.relevantIds);
    if (item.rankedIds.slice(0, 1).some((id) => rel.has(id))) r1++;
    if (item.rankedIds.slice(0, 5).some((id) => rel.has(id))) r5++;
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
    mrr: Math.round((mrr / n) * 1000) / 1000,
    ndcgAt5: Math.round((ndcg5 / n) * 1000) / 1000,
  };
}

async function runHeldOutEval(modelId: string) {
  const now = Date.now();
  await chrome.runtime.sendMessage({ type: 'SWITCH_EMBEDDING_MODEL', modelId });
  const initRes = (await sendOffscreenViaBridge({
    type: 'OFFSCREEN_INIT_EMBEDDER',
    modelId,
  })) as { ok: boolean; error?: string };
  if (!initRes?.ok) throw new Error(`Model ${modelId} failed init: ${initRes?.error}`);

  const db = new RewindDatabase(`rewind-ho-${modelId.replace(/[^a-z0-9]/gi, '_')}`);
  await db.delete();
  await db.open();
  const repo = new RewindRepository(db);
  await repo.init();

  const docIdToCorpusId = new Map<string, string>();
  const docsToEmbed: Array<{ docId: string; chunkId: string; text: string }> = [];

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
    const chunk = await db.chunks.where('documentId').equals(up.documentId).first();
    docsToEmbed.push({
      docId: up.documentId,
      chunkId: chunk?.id ?? `${up.documentId}#0`,
      text: chunk?.text ?? `${item.title}\n\n${item.text}`,
    });
  }

  // Add held-out PDF document + near-duplicate mirror for suppression verification
  const pdfUp = await repo.upsertPdfDocument({
    normalizedUrl: 'local-pdf://heldout-arch/quarterly-review.pdf',
    domain: 'local-pdf',
    title: 'Quarterly Systems Architecture Review PDF',
    fileName: 'quarterly-review.pdf',
    sourceType: 'pdf_file',
    pages: [{ pageNumber: 1, text: 'Distributed architecture review covering storage reliability and failover.' }],
    pageCount: 1,
    indexedPages: 1,
    fileSizeBytes: 24_000,
    isScannedLikely: false,
    isTruncated: false,
    originalCharCount: 72,
  });
  docIdToCorpusId.set(pdfUp.documentId, 'ho_pdf_arch');
  const pdfChunk = await db.chunks.where('documentId').equals(pdfUp.documentId).first();
  docsToEmbed.push({
    docId: pdfUp.documentId,
    chunkId: pdfChunk?.id ?? `${pdfUp.documentId}#0`,
    text: pdfChunk?.text ?? 'Quarterly Systems Architecture Review PDF Distributed architecture review',
  });

  // Near-duplicate mirror of k8s networking
  const k8sDoc = EXPANDED_MULTILINGUAL_CORPUS.find((d) => d.id === 'doc_k8s_net')!;
  const dupUp = await repo.upsertCapturedPage({
    normalizedUrl: 'https://mirror-k8s.example.org/cni-networking-copy',
    domain: 'mirror-k8s.example.org',
    title: k8sDoc.title,
    description: k8sDoc.text.slice(0, 120),
    text: `${k8sDoc.text} (Mirror copy)`,
    categoryHint: 'documentation',
    originalCharCount: k8sDoc.text.length + 14,
    isTruncated: false,
    visitedAt: now - 10 * 86_400_000,
  });
  docIdToCorpusId.set(dupUp.documentId, 'doc_k8s_net_dup');
  const dupChunk = await db.chunks.where('documentId').equals(dupUp.documentId).first();
  docsToEmbed.push({
    docId: dupUp.documentId,
    chunkId: dupChunk?.id ?? `${dupUp.documentId}#0`,
    text: dupChunk?.text ?? `${k8sDoc.title}\n\n${k8sDoc.text}`,
  });

  // Scoped collection containing redis eviction doc
  const col = await repo.createCollection('Heldout Caching Collection');
  const redisDbDocId = [...docIdToCorpusId.entries()].find(([, v]) => v === 'doc_redis_eviction')![0];
  await repo.addDocumentToCollection(col.id, redisDbDocId);

  const vecs = await embedViaOffscreen(
    docsToEmbed.map((d) => d.text),
    modelId,
    'passage',
  );
  for (let i = 0; i < docsToEmbed.length; i++) {
    await repo.saveChunkEmbeddings(docsToEmbed[i]!.docId, modelId, [
      { chunkId: docsToEmbed[i]!.chunkId, vector: vecs[i]! },
    ]);
  }

  const vectorCache = new VectorIndexCache();
  await vectorCache.getAll(db);

  const allQueries = [...HELD_OUT_QUERIES.map((q) => q.query), ...NO_RESULT_QUERIES];
  const cleanedTexts = allQueries.map((q) => parseNaturalLanguageQuery(q, now).cleanedQuery || q);
  const qVecs = await embedViaOffscreen(cleanedTexts, modelId, 'query');

  const evaluated: Array<{
    id: string;
    kind: string;
    relevantIds: string[];
    rankedIds: string[];
    durationMs: number;
  }> = [];

  for (let i = 0; i < HELD_OUT_QUERIES.length; i++) {
    const hq = HELD_OUT_QUERIES[i]!;
    const qv = qVecs[i]!;
    const out = await executeHybridSearch(db, hq.query, {
      vectorCache,
      modelId,
      explicitFilters: hq.collectionScoped ? { collectionId: col.id } : undefined,
      embedQuery: async () => qv,
      limit: 10,
      now,
    });
    evaluated.push({
      id: hq.id,
      kind: hq.kind,
      relevantIds: hq.relevantIds,
      rankedIds: out.results.map((r) => docIdToCorpusId.get(r.document.id) ?? r.document.id),
      durationMs: out.durationMs,
    });
  }

  // Negative/zero-result false positive check
  let falsePositives = 0;
  const zeroResultDetails: Array<{ query: string; count: number; topScore: number }> = [];
  for (let j = 0; j < NO_RESULT_QUERIES.length; j++) {
    const q = NO_RESULT_QUERIES[j]!;
    const qv = qVecs[HELD_OUT_QUERIES.length + j]!;
    const out = await executeHybridSearch(db, q, {
      vectorCache,
      modelId,
      embedQuery: async () => qv,
      limit: 10,
      now,
    });
    if (out.results.length > 0) falsePositives++;
    zeroResultDetails.push({
      query: q,
      count: out.results.length,
      topScore: out.results[0]?.semanticScore ?? 0,
    });
  }

  // Near-duplicate check
  const dupVec = (await embedViaOffscreen(['kubernetes cni pod networking'], modelId, 'query'))[0]!;
  const dupSearch = await executeHybridSearch(db, 'kubernetes cni pod networking', {
    vectorCache,
    modelId,
    embedQuery: async () => dupVec,
    limit: 5,
    now,
  });
  const dupHits = dupSearch.results.filter(
    (r) =>
      docIdToCorpusId.get(r.document.id) === 'doc_k8s_net' ||
      docIdToCorpusId.get(r.document.id) === 'doc_k8s_net_dup',
  ).length;

  await db.delete();
  return {
    modelId,
    overall: computeMetrics(evaluated),
    misses: evaluated.filter((e) => !e.rankedIds.slice(0, 5).some((id) => e.relevantIds.includes(id))),
    falsePositives,
    zeroResultQueriesTested: NO_RESULT_QUERIES.length,
    falsePositiveRatePct: Math.round((falsePositives / NO_RESULT_QUERIES.length) * 1000) / 10,
    zeroResultDetails,
    nearDuplicateHitsReturned: dupHits,
  };
}

(globalThis as unknown as { __runHeldOutEval: typeof runHeldOutEval }).__runHeldOutEval = runHeldOutEval;

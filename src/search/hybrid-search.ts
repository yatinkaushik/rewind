import { DEFAULT_EMBEDDING_MODEL, getEmbeddingModelSpec } from '@/ai/constants';
import type { RewindDatabase } from '@/db/schema';
import { VaultLockedError, type VaultManager } from '@/db/vault-manager';
import { normalizeDomainRule } from '@/privacy/sensitive-rules';
import type { DocumentRecord, SearchFilters } from '@/types/domain';
import type { SearchResponsePayload } from '@/types/messages';
import { searchBm25, type KeywordPostingCache } from './bm25';
import { parseNaturalLanguageQuery } from './query-parser';
import { fuseResultsRrf } from './rrf';
import { tokenizeText } from './tokenizer';
import { searchSemanticVectors, type VectorIndexCache } from './vector';

export type QueryEmbedderFn = (query: string) => Promise<Float32Array | null>;

export interface HybridSearchOptions {
  explicitFilters?: SearchFilters;
  limit?: number;
  embedQuery?: QueryEmbedderFn;
  vectorCache?: VectorIndexCache;
  keywordCache?: KeywordPostingCache;
  modelId?: string;
  now?: number;
  vault?: VaultManager;
}

function mergeFilters(parsed: SearchFilters, explicit?: SearchFilters): SearchFilters {
  const mergedExclude = [
    ...(parsed.excludeDomains ?? []),
    ...(explicit?.excludeDomains ?? []),
  ].map((d) => normalizeDomainRule(d)).filter(Boolean);
  return {
    dateFrom: explicit?.dateFrom ?? parsed.dateFrom,
    dateTo: explicit?.dateTo ?? parsed.dateTo,
    domain: explicit?.domain ? normalizeDomainRule(explicit.domain) : parsed.domain,
    excludeDomains: mergedExclude.length > 0 ? Array.from(new Set(mergedExclude)) : undefined,
    sourceType: explicit?.sourceType ?? parsed.sourceType,
    category: explicit?.category ?? parsed.category,
    collectionId: explicit?.collectionId ?? parsed.collectionId,
  };
}

function matchesFilters(doc: DocumentRecord, filters: SearchFilters): boolean {
  if (filters.dateFrom !== undefined && doc.lastVisitedAt < filters.dateFrom) return false;
  if (filters.dateTo !== undefined && doc.lastVisitedAt > filters.dateTo) return false;
  if (filters.category !== undefined && doc.category !== filters.category) return false;
  if (filters.sourceType === 'pdf' && doc.source !== 'pdf_file' && doc.source !== 'pdf_url') {
    return false;
  }
  if (filters.sourceType === 'web' && (doc.source === 'pdf_file' || doc.source === 'pdf_url')) {
    return false;
  }
  if (filters.excludeDomains?.length) {
    for (const ex of filters.excludeDomains) {
      if (doc.domain === ex || doc.domain.endsWith(`.${ex}`)) return false;
    }
  }
  if (filters.domain) {
    const target = normalizeDomainRule(filters.domain);
    if (doc.domain !== target && !doc.domain.endsWith(`.${target}`)) return false;
  }
  return true;
}

async function decodeDocRows(
  rows: Array<DocumentRecord | undefined>,
  vault?: VaultManager,
): Promise<DocumentRecord[]> {
  const present = rows.filter(Boolean) as DocumentRecord[];
  if (present.length === 0) return [];
  if (present.some((d) => Boolean(d.enc))) {
    if (!vault) throw new VaultLockedError();
    return vault.decodeDocuments(present);
  }
  return present;
}

/**
 * Resolves candidate document IDs using IndexedDB indexes when filters are present,
 * or decoded in-memory filtering when vault encryption is enabled.
 */
async function resolveCandidateDocIds(
  db: RewindDatabase,
  filters: SearchFilters,
  vault?: VaultManager,
): Promise<Set<string>> {
  let candidates: DocumentRecord[];

  if (filters.collectionId) {
    const links = await db.collectionItems.where('collectionId').equals(filters.collectionId).toArray();
    const docs = await db.documents.bulkGet(links.map((l) => l.documentId));
    candidates = await decodeDocRows(docs, vault);
  } else if (vault?.isConfigured()) {
    candidates = await decodeDocRows(await db.documents.toArray(), vault);
  } else if (filters.category) {
    candidates = await decodeDocRows(await db.documents.where('category').equals(filters.category).toArray(), vault);
  } else if (filters.domain) {
    const target = normalizeDomainRule(filters.domain);
    candidates = await decodeDocRows(
      await db.documents
        .filter((d) => d.domain === target || d.domain.endsWith(`.${target}`))
        .toArray(),
      vault,
    );
  } else if (filters.dateFrom !== undefined || filters.dateTo !== undefined) {
    const low = filters.dateFrom ?? 0;
    const high = filters.dateTo ?? Number.MAX_SAFE_INTEGER;
    candidates = await decodeDocRows(
      await db.documents.where('lastVisitedAt').between(low, high, true, true).toArray(),
      vault,
    );
  } else if (
    filters.sourceType === 'pdf' ||
    filters.sourceType === 'web' ||
    (filters.excludeDomains?.length ?? 0) > 0
  ) {
    candidates = await decodeDocRows(await db.documents.toArray(), vault);
  } else {
    candidates = [];
  }

  const ids = new Set<string>();
  for (const doc of candidates) {
    if (matchesFilters(doc, filters)) ids.add(doc.id);
  }
  return ids;
}

/**
 * Executes hybrid BM25 + dense vector semantic search with Reciprocal Rank Fusion (k=60).
 * Only fetches full DocumentRecords for the top candidate IDs (O(top-K) document reads).
 */
export async function executeHybridSearch(
  db: RewindDatabase,
  rawQuery: string,
  options: HybridSearchOptions = {},
): Promise<SearchResponsePayload> {
  const vault = options.vault;
  if (vault) {
    await vault.ensureSynced();
    vault.assertReadable();
  }

  const startMs = performance.now();
  const now = options.now ?? Date.now();
  const limit = Math.max(1, Math.min(100, options.limit ?? 20));

  const parsed = parseNaturalLanguageQuery(rawQuery, now);
  const filters = mergeFilters(parsed.extractedFilters, options.explicitFilters);
  const hasFilters =
    filters.dateFrom !== undefined ||
    filters.dateTo !== undefined ||
    filters.domain !== undefined ||
    (filters.excludeDomains?.length ?? 0) > 0 ||
    (filters.sourceType !== undefined && filters.sourceType !== 'all') ||
    filters.category !== undefined ||
    filters.collectionId !== undefined;

  const totalDocCount = await db.documents.count();
  if (totalDocCount === 0) {
    return {
      results: [],
      interpretedFilters: filters,
      cleanedQuery: parsed.cleanedQuery.trim(),
      durationMs: Math.round((performance.now() - startMs) * 100) / 100,
      usedSemantic: false,
    };
  }

  const filterSet = hasFilters ? await resolveCandidateDocIds(db, filters, vault) : undefined;
  const searchText = parsed.cleanedQuery.trim();

  // Filter-only query (no remaining content query terms)
  if (!searchText || (filterSet && filterSet.size === 0)) {
    const rawMatchedDocs = filterSet
      ? await db.documents.bulkGet(Array.from(filterSet))
      : vault?.isConfigured()
        ? await db.documents.toArray()
        : await db.documents.orderBy('lastVisitedAt').reverse().limit(limit).toArray();
    const matchedDocs = await decodeDocRows(rawMatchedDocs, vault);

    matchedDocs.sort((a, b) => b.lastVisitedAt - a.lastVisitedAt);
    const sliced = matchedDocs.slice(0, limit);

    return {
      results: sliced.map((doc) => ({
        document: doc,
        score: 1,
        keywordScore: 0,
        semanticScore: 0,
        snippet: (doc.description || doc.text || doc.title).slice(0, 220),
        matchedTerms: [],
        matchSource: 'keyword',
      })),
      interpretedFilters: filters,
      cleanedQuery: searchText,
      durationMs: Math.round((performance.now() - startMs) * 100) / 100,
      usedSemantic: false,
    };
  }

  const [keywordHits, queryVector] = await Promise.all([
    searchBm25(db, searchText, totalDocCount, {
      candidateDocIds: filterSet,
      vault,
      topK: limit * 3,
      cache: options.keywordCache,
    }),
    options.embedQuery ? options.embedQuery(searchText).catch(() => null) : Promise.resolve(null),
  ]);

  const activeModelId = options.modelId ?? DEFAULT_EMBEDDING_MODEL;
  const modelSpec = getEmbeddingModelSpec(activeModelId);
  let semanticHits = [] as Awaited<ReturnType<typeof searchSemanticVectors>>;
  let usedSemantic = false;

  if (queryVector && queryVector.length > 0) {
    semanticHits = await searchSemanticVectors(db, queryVector, {
      candidateDocIds: filterSet,
      cache: options.vectorCache,
      minScore: modelSpec.minSemanticScore,
      modelId: options.modelId,
      vault,
      topK: limit * 4,
    });
    usedSemantic = semanticHits.length > 0;
  }

  const topKw = keywordHits.slice(0, limit * 3);
  const topSem = semanticHits.slice(0, limit * 3);

  // Fetch ONLY the candidate winning DocumentRecords & chunks needed for ranking + snippets
  const winningDocIds = Array.from(
    new Set([...topKw.map((h) => h.documentId), ...topSem.map((h) => h.documentId)]),
  );

  const documentsById = new Map<string, DocumentRecord>();
  if (winningDocIds.length > 0) {
    const fetchedDocs = await decodeDocRows(await db.documents.bulkGet(winningDocIds), vault);
    for (const doc of fetchedDocs) {
      documentsById.set(doc.id, doc);
    }
  }

  const chunkIdsToLoad = topSem.map((h) => h.bestChunkId);
  const chunkTextById = new Map<string, string>();
  const chunkPageById = new Map<string, number | undefined>();
  if (chunkIdsToLoad.length > 0) {
    const rawChunks = await db.chunks.bulkGet(chunkIdsToLoad);
    for (const rawC of rawChunks) {
      if (!rawC) continue;
      let c = rawC;
      if (c.enc) {
        if (!vault) throw new VaultLockedError();
        c = await vault.decodeChunk(c);
      }
      chunkTextById.set(c.id, c.text);
      if (c.pageNumber !== undefined) chunkPageById.set(c.id, c.pageNumber);
    }
  }

  const queryTerms = Array.from(new Set(tokenizeText(searchText)));
  const fused = fuseResultsRrf({
    keywordHits: topKw,
    semanticHits: topSem,
    documentsById,
    chunkTextById,
    chunkPageById,
    queryTerms,
    categoryBoosts: parsed.categoryBoosts,
    exactPhrases: parsed.exactPhrases,
    entityHints: parsed.entityHints,
    softTimeWindow: parsed.softTimeWindow,
    semanticOnlyMinScore: modelSpec.minSemanticScore,
    k: 60,
    now,
  });

  return {
    results: fused.slice(0, limit),
    interpretedFilters: filters,
    cleanedQuery: searchText,
    durationMs: Math.round((performance.now() - startMs) * 100) / 100,
    usedSemantic,
  };
}

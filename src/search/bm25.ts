import type { RewindDatabase } from '@/db/schema';
import { VaultLockedError, type VaultManager } from '@/db/vault-manager';
import type { KeywordIndexEntry } from '@/types/domain';
import { tokenizeText } from './tokenizer';

export interface Bm25Match {
  documentId: string;
  score: number;
  matchedTerms: string[];
}

export interface Bm25Options {
  k1?: number;
  b?: number;
  titleWeight?: number;
  candidateDocIds?: Set<string>;
  vault?: VaultManager;
  topK?: number;
  cache?: KeywordPostingCache;
}

/**
 * Bounded LRU cache of decoded posting lists for hot BM25 query terms.
 * Invalidated on database mutations or Vault lock so stale/sensitive entries never linger.
 */
export class KeywordPostingCache {
  private readonly map = new Map<string, KeywordIndexEntry[]>();
  private totalPostings = 0;

  constructor(private readonly maxPostings = 250_000) {}

  invalidate(): void {
    this.map.clear();
    this.totalPostings = 0;
  }

  /**
   * Incrementally prunes postings for one modified/deleted document so unrelated cached
   * query terms remain hot without full-cache thrashing on every page capture.
   */
  invalidateDocument(documentId: string): void {
    for (const [key, list] of this.map.entries()) {
      const idx = list.findIndex((p) => p.documentId === documentId);
      if (idx !== -1) {
        this.map.delete(key);
        this.totalPostings -= list.length;
      }
    }
  }

  get(lookupKey: string): KeywordIndexEntry[] | undefined {
    const val = this.map.get(lookupKey);
    if (!val) return undefined;
    // Refresh LRU order
    this.map.delete(lookupKey);
    this.map.set(lookupKey, val);
    return val;
  }

  set(lookupKey: string, postings: KeywordIndexEntry[]): void {
    if (postings.length > this.maxPostings) return;
    const prev = this.map.get(lookupKey);
    if (prev) {
      this.totalPostings -= prev.length;
      this.map.delete(lookupKey);
    }
    while (this.totalPostings + postings.length > this.maxPostings && this.map.size > 0) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey === undefined) break;
      const evicted = this.map.get(oldestKey)!;
      this.totalPostings -= evicted.length;
      this.map.delete(oldestKey);
    }
    this.map.set(lookupKey, postings);
    this.totalPostings += postings.length;
  }
}

/**
 * Computes BM25 scores over the persisted inverted keywordIndex table.
 * Reads postings per query term in parallel, tracks term coverage via bitmasks
 * to avoid per-document Set allocations, and supports HMAC-blinded Vault terms.
 */
export async function searchBm25(
  db: RewindDatabase,
  query: string,
  totalDocCount: number,
  options: Bm25Options = {},
): Promise<Bm25Match[]> {
  const vault = options.vault;
  if (vault) {
    await vault.ensureSynced();
    vault.assertReadable();
  }

  const queryTerms = Array.from(new Set(tokenizeText(query)));
  if (queryTerms.length === 0 || totalDocCount === 0) return [];

  const k1 = options.k1 ?? 1.2;
  const b = options.b ?? 0.75;
  const titleWeight = options.titleWeight ?? 2.2;
  const candidateFilter = options.candidateDocIds;

  const lookupKeys = await Promise.all(
    queryTerms.map(async (term) => ({
      plainTerm: term,
      lookupKey: vault ? await vault.blindTerm(term) : term,
    })),
  );

  // Query each term with IDBKeyRange.only() in parallel (hitting bounded LRU cache on warm terms)
  const rawPerTerm = await Promise.all(
    lookupKeys.map(async ({ lookupKey }) => {
      const cached = options.cache?.get(lookupKey);
      if (cached) return { lookupKey, rows: cached, fromCache: true };
      const rows = await db.keywordIndex.where('term').equals(lookupKey).toArray();
      return { lookupKey, rows, fromCache: false };
    }),
  );

  const grouped: Array<{ plainTerm: string; postings: KeywordIndexEntry[] }> = [];
  let totalDocLengthSample = 0;
  const seenDocsForAvg = new Set<string>();

  for (let tIdx = 0; tIdx < rawPerTerm.length; tIdx++) {
    const { lookupKey, rows: rawList, fromCache } = rawPerTerm[tIdx]!;
    if (rawList.length === 0) continue;

    let decodedList: KeywordIndexEntry[];
    if (!fromCache && rawList[0]!.enc) {
      if (!vault) throw new VaultLockedError();
      decodedList = await Promise.all(
        rawList.map((p) => (p.enc ? vault.decodeKeywordEntry(p) : p)),
      );
    } else {
      decodedList = rawList;
    }
    if (!fromCache && options.cache) {
      options.cache.set(lookupKey, decodedList);
    }

    const filtered: KeywordIndexEntry[] = candidateFilter ? [] : decodedList;
    for (let i = 0; i < decodedList.length; i++) {
      const p = decodedList[i]!;
      if (candidateFilter) {
        if (!candidateFilter.has(p.documentId)) continue;
        filtered.push(p);
      }
      if (!seenDocsForAvg.has(p.documentId)) {
        seenDocsForAvg.add(p.documentId);
        totalDocLengthSample += p.docLength;
      }
    }
    if (filtered.length > 0) {
      grouped.push({ plainTerm: lookupKeys[tIdx]!.plainTerm, postings: filtered });
    }
  }

  if (seenDocsForAvg.size === 0 || grouped.length === 0) return [];
  const avgDocLength = Math.max(10, totalDocLengthSample / seenDocsForAvg.size);

  const scores = new Map<string, { score: number; mask: number; termCount: number }>();

  for (let gIdx = 0; gIdx < grouped.length; gIdx++) {
    const termPostings = grouped[gIdx]!.postings;
    const df = termPostings.length;
    const idf = Math.log(1 + (totalDocCount - df + 0.5) / (df + 0.5));
    const bit = gIdx < 30 ? 1 << gIdx : 0;

    for (let i = 0; i < termPostings.length; i++) {
      const posting = termPostings[i]!;
      const effectiveTf = posting.tf + posting.titleTf * titleWeight;
      const dlNorm = 1 - b + b * (posting.docLength / avgDocLength);
      const tfComponent = (effectiveTf * (k1 + 1)) / (effectiveTf + k1 * dlNorm);
      const contribution = idf * tfComponent;

      const existing = scores.get(posting.documentId);
      if (existing) {
        existing.score += contribution;
        if (bit === 0 || (existing.mask & bit) === 0) {
          existing.mask |= bit;
          existing.termCount++;
        }
      } else {
        scores.set(posting.documentId, { score: contribution, mask: bit, termCount: 1 });
      }
    }
  }

  const rankedPairs: Array<{ documentId: string; finalScore: number; mask: number }> = [];
  for (const [documentId, entry] of scores.entries()) {
    const coverageBonus = 1 + 0.25 * (entry.termCount / queryTerms.length);
    rankedPairs.push({
      documentId,
      finalScore: entry.score * coverageBonus,
      mask: entry.mask,
    });
  }
  rankedPairs.sort((aMatch, bMatch) => bMatch.finalScore - aMatch.finalScore);

  const sliceEnd = options.topK ? Math.min(rankedPairs.length, options.topK) : rankedPairs.length;
  const results: Bm25Match[] = new Array(sliceEnd);
  for (let i = 0; i < sliceEnd; i++) {
    const row = rankedPairs[i]!;
    const matchedTerms: string[] = [];
    for (let gIdx = 0; gIdx < Math.min(30, grouped.length); gIdx++) {
      if ((row.mask & (1 << gIdx)) !== 0) {
        matchedTerms.push(grouped[gIdx]!.plainTerm);
      }
    }
    results[i] = {
      documentId: row.documentId,
      score: row.finalScore,
      matchedTerms,
    };
  }
  return results;
}

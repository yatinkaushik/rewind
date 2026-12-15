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
}

/**
 * Computes BM25 scores over the persisted inverted keywordIndex table.
 * Only reads postings matching query terms (plaintext or HMAC-blinded in vault mode),
 * avoiding full-table scans.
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

  const lookupKeys = await Promise.all(
    queryTerms.map(async (term) => ({
      plainTerm: term,
      lookupKey: vault ? await vault.blindTerm(term) : term,
    })),
  );
  const plainByLookupKey = new Map(lookupKeys.map((k) => [k.lookupKey, k.plainTerm]));

  // Query each term with IDBKeyRange.only() in parallel instead of a wide anyOf() cursor span
  const postingsPerTerm = await Promise.all(
    lookupKeys.map(({ lookupKey }) => db.keywordIndex.where('term').equals(lookupKey).toArray()),
  );
  const rawPostings = postingsPerTerm.flat();
  if (rawPostings.length === 0) return [];

  const postings: KeywordIndexEntry[] = await Promise.all(
    rawPostings.map(async (p) => {
      if (p.enc) {
        if (!vault) throw new VaultLockedError();
        return vault.decodeKeywordEntry(p);
      }
      return p;
    }),
  );

  // Group postings by plain term to compute document frequencies (DF)
  const postingsByTerm = new Map<string, KeywordIndexEntry[]>();
  let totalDocLengthSample = 0;
  const seenDocsForAvg = new Map<string, number>();

  for (const p of postings) {
    if (options.candidateDocIds && !options.candidateDocIds.has(p.documentId)) {
      continue;
    }
    const plainTerm = plainByLookupKey.get(p.term) ?? p.term;
    const list = postingsByTerm.get(plainTerm);
    if (list) list.push(p);
    else postingsByTerm.set(plainTerm, [p]);

    if (!seenDocsForAvg.has(p.documentId)) {
      seenDocsForAvg.set(p.documentId, p.docLength);
      totalDocLengthSample += p.docLength;
    }
  }

  if (seenDocsForAvg.size === 0) return [];
  const avgDocLength = Math.max(10, totalDocLengthSample / seenDocsForAvg.size);

  const scores = new Map<string, { score: number; terms: Set<string> }>();

  for (const [term, termPostings] of postingsByTerm.entries()) {
    const df = termPostings.length;
    const idf = Math.log(1 + (totalDocCount - df + 0.5) / (df + 0.5));

    for (const posting of termPostings) {
      const effectiveTf = posting.tf + posting.titleTf * titleWeight;
      const dlNorm = 1 - b + b * (posting.docLength / avgDocLength);
      const tfComponent = (effectiveTf * (k1 + 1)) / (effectiveTf + k1 * dlNorm);
      const contribution = idf * tfComponent;

      const existing = scores.get(posting.documentId);
      if (existing) {
        existing.score += contribution;
        existing.terms.add(term);
      } else {
        scores.set(posting.documentId, { score: contribution, terms: new Set([term]) });
      }
    }
  }

  // Boost documents matching a higher fraction of distinct query terms
  const results: Bm25Match[] = [];
  for (const [documentId, entry] of scores.entries()) {
    const coverageBonus = 1 + 0.25 * (entry.terms.size / queryTerms.length);
    results.push({
      documentId,
      score: entry.score * coverageBonus,
      matchedTerms: Array.from(entry.terms),
    });
  }

  results.sort((a, bMatch) => bMatch.score - a.score);
  return results;
}

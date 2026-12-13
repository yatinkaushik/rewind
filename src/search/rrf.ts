import type { DocumentRecord, PageCategory } from '@/types/domain';
import type { Bm25Match } from './bm25';
import type { VectorSearchHit } from './vector';

export interface RrfFusionInput {
  keywordHits: Bm25Match[];
  semanticHits: VectorSearchHit[];
  documentsById: Map<string, DocumentRecord>;
  chunkTextById: Map<string, string>;
  queryTerms: string[];
  categoryBoosts?: PageCategory[];
  k?: number;
  now?: number;
}

export interface FusedCandidate {
  document: DocumentRecord;
  score: number;
  keywordScore: number;
  semanticScore: number;
  snippet: string;
  matchedTerms: string[];
  matchSource: 'hybrid' | 'keyword' | 'semantic';
}

export function extractBestSnippet(
  doc: DocumentRecord,
  bestChunkText: string | undefined,
  queryTerms: string[],
  maxLength = 220,
): string {
  const sourceText = (bestChunkText || doc.text || doc.description || doc.title).trim();
  if (!sourceText) return doc.url;

  const lower = sourceText.toLowerCase();
  let bestPos = -1;
  for (const term of queryTerms) {
    const idx = lower.indexOf(term.toLowerCase());
    if (idx !== -1 && (bestPos === -1 || idx < bestPos)) {
      bestPos = idx;
    }
  }

  if (bestPos === -1) {
    return sourceText.length > maxLength ? `${sourceText.slice(0, maxLength - 1)}…` : sourceText;
  }

  const start = Math.max(0, bestPos - Math.floor(maxLength * 0.3));
  const end = Math.min(sourceText.length, start + maxLength);
  let slice = sourceText.slice(start, end).replace(/\s+/g, ' ').trim();
  if (start > 0) slice = `…${slice}`;
  if (end < sourceText.length) slice = `${slice}…`;
  return slice;
}

/**
 * Combines BM25 keyword rankings and cosine semantic rankings using
 * Reciprocal Rank Fusion (k = 60 by default), augmented with gentle
 * recency, visit frequency, title overlap, and soft category boosts.
 */
export function fuseResultsRrf(input: RrfFusionInput): FusedCandidate[] {
  const k = input.k ?? 60;
  const now = input.now ?? Date.now();
  const catBoostSet = new Set(input.categoryBoosts ?? []);

  const kwRank = new Map<string, { rank: number; match: Bm25Match }>();
  input.keywordHits.forEach((m, idx) => {
    kwRank.set(m.documentId, { rank: idx + 1, match: m });
  });

  const semRank = new Map<string, { rank: number; hit: VectorSearchHit }>();
  input.semanticHits.forEach((h, idx) => {
    semRank.set(h.documentId, { rank: idx + 1, hit: h });
  });

  const allDocIds = new Set<string>([...kwRank.keys(), ...semRank.keys()]);
  const fused: FusedCandidate[] = [];

  for (const docId of allDocIds) {
    const doc = input.documentsById.get(docId);
    if (!doc) continue;

    const kw = kwRank.get(docId);
    const sem = semRank.get(docId);

    const kwRrf = kw ? 1 / (k + kw.rank) : 0;
    const semRrf = sem ? 1 / (k + sem.rank) : 0;

    // Gentle recency signal (decays smoothly over 30 days, max +10% of single RRF rank)
    const ageDays = Math.max(0, (now - doc.lastVisitedAt) / (24 * 60 * 60 * 1000));
    const recencySignal = 0.0018 * Math.exp(-ageDays / 30);

    // Gentle visit frequency signal
    const visitSignal = 0.0006 * Math.min(5, Math.log1p(doc.visitCount));

    // Soft category match signal
    const catSignal = catBoostSet.has(doc.category) ? 0.0012 : 0;

    const score = kwRrf + semRrf + recencySignal + visitSignal + catSignal;

    const bestChunkText = sem ? input.chunkTextById.get(sem.hit.bestChunkId) : undefined;
    const matchedTerms = kw?.match.matchedTerms ?? [];
    const snippet = extractBestSnippet(
      doc,
      bestChunkText,
      matchedTerms.length > 0 ? matchedTerms : input.queryTerms,
    );

    const matchSource: FusedCandidate['matchSource'] =
      kw && sem ? 'hybrid' : sem ? 'semantic' : 'keyword';

    fused.push({
      document: doc,
      score,
      keywordScore: kw?.match.score ?? 0,
      semanticScore: sem?.hit.score ?? 0,
      snippet,
      matchedTerms,
      matchSource,
    });
  }

  fused.sort((a, b) => b.score - a.score);
  return fused;
}

import { normalizeHtmlEntitiesToPlainText } from '@/capture/text-normalizer';
import type { DocumentRecord, PageCategory } from '@/types/domain';
import type { Bm25Match } from './bm25';
import type { SoftTimeWindow } from './query-parser';
import { tokenizeText } from './tokenizer';
import type { VectorSearchHit } from './vector';

export interface RrfFusionInput {
  keywordHits: Bm25Match[];
  semanticHits: VectorSearchHit[];
  documentsById: Map<string, DocumentRecord>;
  chunkTextById: Map<string, string>;
  chunkPageById?: Map<string, number | undefined>;
  queryTerms: string[];
  categoryBoosts?: PageCategory[];
  exactPhrases?: string[];
  entityHints?: string[];
  softTimeWindow?: SoftTimeWindow;
  semanticOnlyMinScore?: number;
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
  matchReasons?: string[];
  pageNumber?: number;
  matchSource: 'hybrid' | 'keyword' | 'semantic';
}

export function extractBestSnippet(
  doc: DocumentRecord,
  bestChunkText: string | undefined,
  queryTerms: string[],
  maxLength = 220,
): string {
  let rawSource = (bestChunkText || doc.text || doc.description || doc.title).trim();
  // Avoid displaying bibliography/reference blocks when prose text exists earlier in the document
  if (!bestChunkText && doc.text) {
    const refMatch = doc.text.match(
      /\n\n(?:References|Bibliography|Further reading|External links|Citations|Works cited)\s*:?\s*(?:\n|$)/i,
    );
    if (refMatch && refMatch.index !== undefined && refMatch.index >= 240) {
      rawSource = doc.text.slice(0, refMatch.index).trim();
    }
  }
  const sourceText = normalizeHtmlEntitiesToPlainText(rawSource);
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
 * Combines BM25 keyword rankings and dense vector semantic rankings using
 * Reciprocal Rank Fusion (k = 60 by default), enhanced with query-coverage
 * scaling, title/phrase/entity signals, soft time-of-day hints, recency, and
 * calibrated semantic confidence gating.
 */
export function fuseResultsRrf(input: RrfFusionInput): FusedCandidate[] {
  const k = input.k ?? 60;
  const now = input.now ?? Date.now();
  const catBoostSet = new Set(input.categoryBoosts ?? []);
  const exactPhrases = input.exactPhrases ?? [];
  const entityHints = input.entityHints ?? [];
  const semanticOnlyFloor = input.semanticOnlyMinScore ?? 0;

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
  const totalQueryTerms = Math.max(1, input.queryTerms.length);

  for (const docId of allDocIds) {
    const doc = input.documentsById.get(docId);
    if (!doc) continue;

    const kw = kwRank.get(docId);
    const sem = semRank.get(docId);

    // Gate pure-semantic tails below model-calibrated confidence floor
    const hasSemanticSupport = Boolean(sem && sem.hit.score >= semanticOnlyFloor);
    if (!kw && sem && !hasSemanticSupport) {
      continue;
    }

    const kwCoverage = kw ? kw.match.matchedTerms.length / totalQueryTerms : 0;
    const kwScale = kw
      ? totalQueryTerms <= 1
        ? 1
        : 0.2 + 0.8 * Math.pow(Math.min(1, kwCoverage), 1.4)
      : 0;
    const kwRrf = kw ? (1 / (k + kw.rank)) * kwScale : 0;
    const semRrf = sem ? 1 / (k + sem.rank) : 0;
    // Continuous calibrated semantic score differentiates high-similarity answers from weak semantic tails
    const semConfSignal = sem ? 0.012 * Math.max(0, Math.min(1, sem.hit.score)) : 0;

    const titleLower = doc.title.toLowerCase();
    const domainLower = doc.domain.toLowerCase();
    const bodyLower = (doc.text || doc.description || '').toLowerCase();

    // Title term overlap & core entity title coverage boost
    const titleWords = tokenizeText(
      doc.title.split(/\s+[-|–—:]\s+/)[0] ?? doc.title,
      { removeStopwords: true },
    );
    let titleMatches = 0;
    for (const qt of input.queryTerms) {
      if (qt.length >= 2 && titleLower.includes(qt.toLowerCase())) {
        titleMatches++;
      }
    }
    const queryTitleRatio = input.queryTerms.length > 0 ? titleMatches / totalQueryTerms : 0;
    let docTitleMatchedCount = 0;
    const querySet = new Set(input.queryTerms.map((t) => t.toLowerCase()));
    for (const tw of titleWords) {
      if (querySet.has(tw)) docTitleMatchedCount++;
    }
    const coreTitleCoverage = titleWords.length > 0 ? docTitleMatchedCount / titleWords.length : 0;
    const titleSignal =
      0.0055 * queryTitleRatio +
      (titleWords.length >= 1 && coreTitleCoverage >= 0.8 ? 0.0038 : 0.002 * coreTitleCoverage);

    // Exact quoted phrase or strong entity hint boost
    let phraseSignal = 0;
    let hasExactPhrase = false;
    for (const phrase of exactPhrases) {
      if (titleLower.includes(phrase)) {
        phraseSignal += 0.0075;
        hasExactPhrase = true;
      } else if (bodyLower.includes(phrase)) {
        phraseSignal += 0.0038;
        hasExactPhrase = true;
      }
    }

    let entityHits = 0;
    for (const entity of entityHints) {
      if (titleLower.includes(entity) || domainLower.includes(entity)) {
        entityHits++;
      }
    }
    const entitySignal = Math.min(0.0064, entityHits * 0.0032);

    // Drop single-word incidental hits on multi-term queries with zero semantic/phrase support
    if (
      kw &&
      !hasSemanticSupport &&
      !hasExactPhrase &&
      ((totalQueryTerms >= 3 && kwCoverage < 0.34 && titleMatches === 0 && entityHits === 0) ||
        (totalQueryTerms >= 4 && kw.match.matchedTerms.length <= 1 && coreTitleCoverage < 0.5))
    ) {
      continue;
    }

    // Metadata tie-breakers kept smaller than primary relevance & rank gaps
    const ageDays = Math.max(0, (now - doc.lastVisitedAt) / (24 * 60 * 60 * 1000));
    const recencySignal = 0.0004 * Math.exp(-ageDays / 30);

    // Soft local time-of-day window signal (e.g., standalone "before lunch")
    let timeWindowSignal = 0;
    if (input.softTimeWindow) {
      const hour = new Date(doc.lastVisitedAt).getHours();
      if (hour >= input.softTimeWindow.startHour && hour < input.softTimeWindow.endHour) {
        timeWindowSignal = 0.0014;
      }
    }

    const visitSignal = 0.00015 * Math.min(3, Math.log1p(doc.visitCount));
    const catSignal = catBoostSet.has(doc.category) ? 0.0006 : 0;
    const contentRichSignal = doc.indexingStatus === 'metadata_only' ? 0 : 0.0001;

    const score =
      kwRrf +
      semRrf +
      semConfSignal +
      titleSignal +
      phraseSignal +
      entitySignal +
      recencySignal +
      timeWindowSignal +
      visitSignal +
      catSignal +
      contentRichSignal;

    const bestChunkText = sem ? input.chunkTextById.get(sem.hit.bestChunkId) : undefined;
    let pageNumber = sem ? input.chunkPageById?.get(sem.hit.bestChunkId) : undefined;
    const matchedTerms = kw?.match.matchedTerms ?? [];
    if (pageNumber === undefined && (doc.source === 'pdf_file' || doc.source === 'pdf_url')) {
      const searchTerms = matchedTerms.length > 0 ? matchedTerms : input.queryTerms;
      const bodyL = doc.text.toLowerCase();
      for (const t of searchTerms) {
        const pos = bodyL.indexOf(t.toLowerCase());
        if (pos !== -1) {
          const before = doc.text.slice(Math.max(0, pos - 2000), pos);
          const markers = [...before.matchAll(/\[Page (\d+)\]/g)];
          const last = markers[markers.length - 1];
          if (last?.[1]) {
            pageNumber = Number(last[1]);
            break;
          }
        }
      }
      if (pageNumber === undefined) pageNumber = 1;
    }
    const snippet = extractBestSnippet(
      doc,
      bestChunkText,
      matchedTerms.length > 0 ? matchedTerms : input.queryTerms,
    );

    const matchSource: FusedCandidate['matchSource'] =
      kw && sem ? 'hybrid' : sem ? 'semantic' : 'keyword';

    const matchReasons: string[] = [];
    if (hasExactPhrase) matchReasons.push('Exact phrase');
    if (titleMatches > 0) matchReasons.push('Title match');
    if (entityHits > 0) matchReasons.push('Entity/domain');
    if (sem && !kw) matchReasons.push('Semantic concept');
    else if (kw && sem) matchReasons.push('Dual match');
    if (timeWindowSignal > 0 && input.softTimeWindow) {
      matchReasons.push(`Opened ${input.softTimeWindow.label}`);
    }

    fused.push({
      document: doc,
      score,
      keywordScore: kw?.match.score ?? 0,
      semanticScore: sem?.hit.score ?? 0,
      snippet,
      matchedTerms,
      matchReasons: matchReasons.slice(0, 3),
      pageNumber,
      matchSource,
    });
  }

  fused.sort(
    (a, b) =>
      b.score - a.score ||
      b.document.lastVisitedAt - a.document.lastVisitedAt ||
      a.document.id.localeCompare(b.document.id),
  );

  // Cross-URL near-duplicate suppression: collapse identical canonicalUrl, contentHash,
  // identical (domain + normalized title), or long exact cross-domain mirrored titles (>=28 chars).
  const seenCanon = new Set<string>();
  const seenHashes = new Set<string>();
  const seenTitleDomain = new Set<string>();
  const seenLongExactTitle = new Set<string>();
  const deduped: FusedCandidate[] = [];

  for (const item of fused) {
    const d = item.document;
    const canon = d.canonicalUrl?.trim().toLowerCase();
    const hash = d.contentHash && d.text.length > 80 ? d.contentHash : '';
    const normTitle = d.title.trim().toLowerCase();
    const titleKey = normTitle.length > 6 ? `${d.domain}|${normTitle}` : '';
    const exactLongTitle = normTitle.length >= 28 ? normTitle : '';

    if (
      (canon && seenCanon.has(canon)) ||
      (hash && seenHashes.has(hash)) ||
      (titleKey && seenTitleDomain.has(titleKey)) ||
      (exactLongTitle && seenLongExactTitle.has(exactLongTitle))
    ) {
      continue;
    }
    if (canon) seenCanon.add(canon);
    if (hash) seenHashes.add(hash);
    if (titleKey) seenTitleDomain.add(titleKey);
    if (exactLongTitle) seenLongExactTitle.add(exactLongTitle);
    deduped.push(item);
  }

  return deduped;
}

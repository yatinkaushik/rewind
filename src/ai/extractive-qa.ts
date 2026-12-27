import { tokenizeText } from '@/search/tokenizer';
import type { ChatMessageRecord, Citation, SearchResult } from '@/types/domain';
import { deduplicateRetrievedResults } from './conversation-context';
import { sanitizeUntrustedContextText } from './prompt-guard';

export interface ExtractiveAnswerInput {
  question: string;
  retrievedResults: SearchResult[];
  priorMessages?: ChatMessageRecord[];
  preferredDocumentIds?: string[];
  resolvedReferenceLabel?: string;
}

export interface GroundedAnswerOutput {
  answer: string;
  citations: Citation[];
  insufficientEvidence: boolean;
}

const QUESTION_META_FILLERS = new Set([
  'difference',
  'between',
  'relationship',
  'important',
  'explain',
  'describe',
  'compare',
  'tell',
  'work',
  'works',
  'working',
  'give',
  'list',
  'show',
  'does',
  'what',
  'which',
  'where',
  'when',
  'why',
  'how',
  'who',
]);

function isCitationNoiseSentence(sentence: string): boolean {
  const trimmed = sentence.trim();
  if (/^(?:references|bibliography|further reading|external links)\s*:?/i.test(trimmed)) {
    return true;
  }
  if (/^\^\s/.test(trimmed) || /\bISBN\s+[0-9-]{8,}/i.test(trimmed) || /\bdoi:\s*10\./i.test(trimmed)) {
    return true;
  }
  return false;
}

function splitSentences(text: string): string[] {
  return text
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 20 && s.length <= 400);
}

function buildTermWeights(
  question: string,
  docs: SearchResult[],
): {
  queryTerms: string[];
  distinctiveTerms: string[];
  weights: Map<string, number>;
} {
  const queryTerms = Array.from(new Set(tokenizeText(question)));
  const distinctiveTerms = queryTerms.filter(
    (t) => !QUESTION_META_FILLERS.has(t) && (t.length >= 3 || /\d/.test(t)),
  );
  const rawEntityMatches =
    question.match(/\b[A-Z][A-Za-z0-9_-]{2,}\b/g)?.map((w) => w.toLowerCase()) ?? [];
  const entitySet = new Set(rawEntityMatches);

  const nDocs = Math.max(1, docs.length);
  const docTokensList = docs.map(
    (r) => new Set(tokenizeText(`${r.document.title} ${r.document.text.slice(0, 4000)}`, { removeStopwords: false })),
  );

  const weights = new Map<string, number>();
  for (const term of queryTerms) {
    let df = 0;
    for (const dt of docTokensList) {
      if (dt.has(term)) df++;
    }
    const idf = Math.log(1 + (nDocs - df + 0.5) / (df + 0.5)) + 0.4;
    const fillerFactor = QUESTION_META_FILLERS.has(term) ? 0.25 : 1;
    const entityBoost = entitySet.has(term) ? 1.45 : 1;
    const numBoost = /\d/.test(term) ? 1.25 : 1;
    weights.set(term, idf * fillerFactor * entityBoost * numBoost);
  }
  return { queryTerms, distinctiveTerms, weights };
}

function scoreSentence(
  sentence: string,
  queryTerms: string[],
  weights: Map<string, number>,
): { score: number; matched: Set<string> } {
  if (queryTerms.length === 0) return { score: 0, matched: new Set() };
  const sentTokens = new Set(tokenizeText(sentence, { removeStopwords: false }));
  const matched = new Set<string>();
  let totalWeight = 0;
  let hitWeight = 0;
  for (const term of queryTerms) {
    const w = weights.get(term) ?? 1;
    totalWeight += w;
    if (sentTokens.has(term)) {
      hitWeight += w;
      matched.add(term);
    }
  }
  if (matched.size === 0 || totalWeight === 0) return { score: 0, matched };
  const hasSpecificValue = /\b(\d[\d,]*\s*(?:rupees|rs|inr|usd|crore|lakh|%|km|gb|mb|ms)|\$\d+|₹\s*\d+)\b/i.test(
    sentence,
  );
  const penalty = isCitationNoiseSentence(sentence) ? 0.25 : 1;
  return {
    score: (hitWeight / totalWeight + (hasSpecificValue ? 0.15 : 0)) * penalty,
    matched,
  };
}

/**
 * Generates a strictly grounded extractive answer from retrieved browsing memories
 * without requiring a generative LLM or external API key.
 */
export function synthesizeExtractiveAnswer(input: ExtractiveAnswerInput): GroundedAnswerOutput {
  const { question, preferredDocumentIds, resolvedReferenceLabel } = input;
  const retrievedResults = deduplicateRetrievedResults(input.retrievedResults);

  if (retrievedResults.length === 0) {
    return {
      answer:
        "I couldn't find any saved pages in your Rewind memory matching that question. Try broadening your terms, checking your filters, or visiting the relevant page while recording is enabled.",
      citations: [],
      insufficientEvidence: true,
    };
  }

  const preferredSet = new Set(preferredDocumentIds ?? []);
  const { queryTerms, distinctiveTerms, weights } = buildTermWeights(question, retrievedResults);
  const activeDistinct = distinctiveTerms.length > 0 ? distinctiveTerms : queryTerms;

  // Score each candidate source using both retrieval score and token-level passage evidence
  const evaluated = retrievedResults.slice(0, 8).map((result) => {
    const rawBody = [result.document.text, result.snippet, result.document.description]
      .filter(Boolean)
      .join('\n');
    const allSentences = splitSentences(rawBody).slice(0, 350);
    const nonNoiseSentences = allSentences.filter((s) => !isCitationNoiseSentence(s));
    const candidateSentences = nonNoiseSentences.length > 0 ? nonNoiseSentences : allSentences;

    const scored = candidateSentences
      .map((s) => ({ s, ...scoreSentence(s, queryTerms, weights) }))
      .sort((a, b) => b.score - a.score);

    const docTokens = new Set(
      tokenizeText(`${result.document.title} ${rawBody.slice(0, 8000)}`, { removeStopwords: false }),
    );
    const distinctMatched = activeDistinct.filter((t) => docTokens.has(t));
    let distinctWeightHit = 0;
    let distinctWeightTotal = 0;
    for (const t of activeDistinct) {
      const w = weights.get(t) ?? 1;
      distinctWeightTotal += w;
      if (docTokens.has(t)) distinctWeightHit += w;
    }
    const weightedCoverage = distinctWeightTotal > 0 ? distinctWeightHit / distinctWeightTotal : 0;
    const isPreferred = preferredSet.has(result.document.id);
    const topSentScore = scored[0]?.score ?? 0;

    return {
      result,
      scored,
      distinctMatchedCount: distinctMatched.length,
      weightedCoverage,
      topSentScore,
      isPreferred,
      combinedEvidence:
        (isPreferred ? 1 : 0) +
        weightedCoverage * 0.65 +
        topSentScore * 0.35 +
        Math.min(0.4, result.semanticScore * 0.4),
    };
  });

  evaluated.sort((a, b) => b.combinedEvidence - a.combinedEvidence);
  const topCandidate = evaluated[0]!;

  // Honest insufficient-evidence gate: reject when no document meaningfully covers the question
  const minRequiredDistinctMatches =
    activeDistinct.length >= 4 ? 2 : activeDistinct.length >= 1 ? 1 : 0;
  const lacksDistinctEvidence =
    !topCandidate.isPreferred &&
    activeDistinct.length > 0 &&
    topCandidate.distinctMatchedCount < minRequiredDistinctMatches &&
    topCandidate.result.semanticScore < 0.52;
  const weakSingleMatch =
    !topCandidate.isPreferred &&
    topCandidate.result.keywordScore === 0 &&
    topCandidate.result.semanticScore < 0.18;

  if (lacksDistinctEvidence || weakSingleMatch) {
    return {
      answer:
        'Your saved browsing memories do not appear to contain strong enough evidence to answer this reliably. Try rephrasing with terms from the page or visiting a relevant source.',
      citations: [],
      insufficientEvidence: true,
    };
  }

  // Filter out noisy secondary sources that share only weak single generic terms (e.g. "black" in jackets)
  const filteredSources = evaluated.filter((cand, idx) => {
    if (idx === 0 || cand.isPreferred) return true;
    if (evaluated.length > 1 && idx >= 4) return false;
    const coverageRatio =
      topCandidate.weightedCoverage > 0 ? cand.weightedCoverage / topCandidate.weightedCoverage : 0;
    if (cand.distinctMatchedCount === 0 && cand.result.semanticScore < 0.45) return false;
    if (activeDistinct.length >= 2 && topCandidate.distinctMatchedCount >= 2 && cand.distinctMatchedCount <= 1 && coverageRatio < 0.42) {
      return false;
    }
    if (cand.combinedEvidence < topCandidate.combinedEvidence * 0.58 && coverageRatio < 0.5) {
      return false;
    }
    return true;
  });

  const isSingleTargetFollowUp =
    preferredSet.size === 1 && filteredSources.some((e) => e.isPreferred);
  const topSources = (isSingleTargetFollowUp ? filteredSources.slice(0, 2) : filteredSources.slice(0, 3));

  const citations: Citation[] = [];
  const bullets: string[] = [];

  topSources.forEach((entry, idx) => {
    const sourceNum = idx + 1;
    const { result, scored } = entry;
    const chosenSentences: string[] = [];
    const maxSentences = idx === 0 ? 2 : 1;

    if (scored.length > 0 && scored[0]!.score > 0) {
      chosenSentences.push(scored[0]!.s);
      if (maxSentences > 1) {
        // Pick a second complementary sentence covering uncovered query terms (for multi-part questions)
        const covered = new Set(scored[0]!.matched);
        let bestSecond: { s: string; gain: number } | null = null;
        for (const item of scored.slice(1, 25)) {
          if (item.s === scored[0]!.s) continue;
          let gain = 0;
          for (const m of item.matched) {
            if (!covered.has(m)) gain += weights.get(m) ?? 1;
          }
          if (gain > 0 && (!bestSecond || gain > bestSecond.gain)) {
            bestSecond = { s: item.s, gain };
          }
        }
        if (bestSecond) {
          chosenSentences.push(bestSecond.s);
        }
      }
    }

    const rawExtract = chosenSentences.length > 0 ? chosenSentences.join(' ') : result.snippet;
    const cleanSummary = sanitizeUntrustedContextText(rawExtract, 460).sanitized;
    const cleanTitle = sanitizeUntrustedContextText(result.document.title, 120).sanitized;
    const dateLabel = new Date(result.document.lastVisitedAt).toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
    });

    const pageLabel = result.pageNumber ? `, p. ${result.pageNumber}` : '';
    bullets.push(`- **${cleanTitle}** (${result.document.domain}${pageLabel}, ${dateLabel}) [${sourceNum}]: ${cleanSummary}`);
    citations.push({
      documentId: result.document.id,
      url: result.document.url,
      title: result.document.title,
      domain: result.document.domain,
      snippet: cleanSummary,
      visitedAt: result.document.lastVisitedAt,
      pageNumber: result.pageNumber,
    });
  });

  const intro = resolvedReferenceLabel
    ? `Following up on **${sanitizeUntrustedContextText(resolvedReferenceLabel, 90).sanitized}** from your local browsing memory:`
    : topSources.length === 1
      ? 'Based on 1 matching page in your local browsing memory:'
      : `Based on ${topSources.length} matching pages in your local browsing memory:`;

  return {
    answer: `${intro}\n\n${bullets.join('\n')}`,
    citations,
    insufficientEvidence: false,
  };
}

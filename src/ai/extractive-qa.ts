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

function splitSentences(text: string): string[] {
  return text
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 20 && s.length <= 360);
}

function scoreSentenceRelevance(sentence: string, queryTerms: string[]): number {
  if (queryTerms.length === 0) return 0;
  const lower = sentence.toLowerCase();
  let hits = 0;
  for (const term of queryTerms) {
    if (lower.includes(term)) hits++;
  }
  const hasSpecificValue = /\b(\d[\d,]*\s*(?:rupees|rs|inr|usd|%|km|gb|mb|ms)|\$\d+|₹\s*\d+)\b/i.test(
    sentence,
  );
  return hits / queryTerms.length + (hasSpecificValue ? 0.25 : 0);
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

  const queryTerms = Array.from(new Set(tokenizeText(question)));
  const preferredSet = new Set(preferredDocumentIds ?? []);

  // Keep preferred resolved follow-up documents first when present
  const ordered =
    preferredSet.size > 0
      ? [
          ...retrievedResults.filter((r) => preferredSet.has(r.document.id)),
          ...retrievedResults.filter((r) => !preferredSet.has(r.document.id)),
        ]
      : retrievedResults;

  const isSingleTargetFollowUp = preferredSet.size === 1 && ordered.some((r) => preferredSet.has(r.document.id));
  const topResults = isSingleTargetFollowUp ? ordered.slice(0, 2) : ordered.slice(0, 4);

  // Verify at least minimal lexical or semantic signal exists (skip check when explicitly referencing a prior citation)
  const bestResult = topResults[0]!;
  if (!preferredSet.has(bestResult.document.id) && bestResult.keywordScore === 0 && bestResult.semanticScore < 0.18) {
    return {
      answer:
        'Your saved browsing memories do not appear to contain strong enough evidence to answer this reliably. Here are the closest pages if you want to inspect them manually, or try rephrasing with specific keywords.',
      citations: topResults.slice(0, 2).map((r) => ({
        documentId: r.document.id,
        url: r.document.url,
        title: r.document.title,
        domain: r.document.domain,
        snippet: r.snippet,
        visitedAt: r.document.lastVisitedAt,
        pageNumber: r.pageNumber,
      })),
      insufficientEvidence: true,
    };
  }

  const citations: Citation[] = [];
  const bullets: string[] = [];

  topResults.forEach((result, idx) => {
    const sourceNum = idx + 1;
    const rawBody = result.document.text || result.snippet || result.document.description;
    const sentences = splitSentences(rawBody);

    const rankedSentences = sentences
      .slice(0, 80)
      .map((s) => ({ s, score: scoreSentenceRelevance(s, queryTerms) }))
      .sort((a, b) => b.score - a.score);

    const chosenSentences: string[] = [];
    const maxSentences = isSingleTargetFollowUp && idx === 0 ? 2 : 1;
    for (const item of rankedSentences) {
      if (chosenSentences.length >= maxSentences) break;
      if (!chosenSentences.includes(item.s)) chosenSentences.push(item.s);
    }
    const rawExtract = chosenSentences.length > 0 ? chosenSentences.join(' ') : result.snippet;

    const cleanSummary = sanitizeUntrustedContextText(rawExtract, 360).sanitized;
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
    : topResults.length === 1
      ? 'Based on 1 matching page in your local browsing memory:'
      : `Based on ${topResults.length} matching pages in your local browsing memory:`;

  return {
    answer: `${intro}\n\n${bullets.join('\n')}`,
    citations,
    insufficientEvidence: false,
  };
}

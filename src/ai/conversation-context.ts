import type { ChatMessageRecord, Citation, SearchResult } from '@/types/domain';

export interface FollowUpResolution {
  retrievalQuery: string;
  preferredDocumentIds: string[];
  resolvedReferenceLabel?: string;
  isFollowUp: boolean;
}

const MAX_BOUNDED_HISTORY = 8;

/**
 * Bounds stored conversation messages passed into follow-up retrieval and prompts.
 */
export function boundConversationHistory(
  priorMessages: ChatMessageRecord[],
  maxMessages = MAX_BOUNDED_HISTORY,
): ChatMessageRecord[] {
  if (priorMessages.length <= maxMessages) return priorMessages;
  return priorMessages.slice(-maxMessages);
}

/**
 * Resolves conversational references such as "the second one", "that article",
 * "what about the other company?", and short follow-ups against recent turns & citations.
 */
export function resolveFollowUpQuery(
  rawQuestion: string,
  priorMessages: ChatMessageRecord[],
): FollowUpResolution {
  const question = rawQuestion.trim();
  if (priorMessages.length === 0) {
    return { retrievalQuery: question, preferredDocumentIds: [], isFollowUp: false };
  }

  const bounded = boundConversationHistory(priorMessages);
  const lastAssistant = [...bounded].reverse().find((m) => m.role === 'assistant');
  const lastUser = [...bounded].reverse().find((m) => m.role === 'user');

  // Collect deduplicated recent citations across the last two assistant turns (most recent first)
  const recentAssistantTurns = bounded.filter((m) => m.role === 'assistant').slice(-2).reverse();
  const orderedCitations: Citation[] = [];
  const seenCitDocIds = new Set<string>();
  for (const turn of recentAssistantTurns) {
    for (const c of turn.citations) {
      if (!seenCitDocIds.has(c.documentId)) {
        seenCitDocIds.add(c.documentId);
        orderedCitations.push(c);
      }
    }
  }

  const lower = question.toLowerCase();

  // 1. Explicit ordinal references against last assistant citations
  const ordinalRules: Array<{ pattern: RegExp; pickIndex: (len: number) => number }> = [
    { pattern: /\b(?:the\s+)?(?:first|1st)\s+(?:one|result|article|page|company|job|link|option)\b/i, pickIndex: () => 0 },
    { pattern: /\b(?:the\s+)?(?:second|2nd)\s+(?:one|result|article|page|company|job|link|option)\b/i, pickIndex: () => 1 },
    { pattern: /\b(?:the\s+)?(?:third|3rd)\s+(?:one|result|article|page|company|job|link|option)\b/i, pickIndex: () => 2 },
    { pattern: /\b(?:the\s+)?(?:fourth|4th)\s+(?:one|result|article|page|company|job|link|option)\b/i, pickIndex: () => 3 },
    { pattern: /\b(?:the\s+)?last\s+(?:one|result|article|page|company|job|link|option)\b/i, pickIndex: (len) => Math.max(0, len - 1) },
  ];

  const lastTurnCitations = lastAssistant?.citations ?? [];
  const targetPool = lastTurnCitations.length > 0 ? lastTurnCitations : orderedCitations;

  for (const rule of ordinalRules) {
    if (rule.pattern.test(lower) && targetPool.length > 0) {
      const idx = rule.pickIndex(targetPool.length);
      const picked = targetPool[idx];
      if (picked) {
        return {
          retrievalQuery: `${picked.title} ${question}`.trim(),
          preferredDocumentIds: [picked.documentId],
          resolvedReferenceLabel: picked.title,
          isFollowUp: true,
        };
      }
    }
  }

  // 2. Alternative entity/item follow-up ("what about the other company?", "the other one")
  if (
    /\b(?:the\s+)?other\s+(?:one|company|article|page|option|listing|site|job|result)\b/i.test(lower) &&
    orderedCitations.length >= 2
  ) {
    // Exclude citation already highlighted directly in the immediately preceding user turn if any
    const alt = orderedCitations.slice(1);
    return {
      retrievalQuery: `${alt.map((c) => c.title).join(' ')} ${question}`.trim(),
      preferredDocumentIds: alt.map((c) => c.documentId),
      resolvedReferenceLabel: alt[0]?.title,
      isFollowUp: true,
    };
  }

  // 3. Singular anaphoric references ("that article", "this page", "its stipend", "tell me more")
  const hasPronounRef =
    /\b(that article|that page|that site|that tutorial|that listing|that job|this article|this page|tell me more|more details|about it|its\s+\w+)\b/i.test(
      lower,
    );

  if (hasPronounRef && targetPool.length > 0) {
    const primary = targetPool[0]!;
    return {
      retrievalQuery: `${primary.title} ${question}`.trim(),
      preferredDocumentIds: [primary.documentId],
      resolvedReferenceLabel: primary.title,
      isFollowUp: true,
    };
  }

  // 4. Genuine conversational continuation follow-ups (explicit anaphora / continuation phrasing),
  // never hijacking standalone topic-switching questions like "What is CricArena?"
  const wordCount = question.split(/\s+/).filter(Boolean).length;
  const hasContinuationCue =
    /\b(it|its|they|them|their|he|him|his|she|her|this|that|those|these|more|else|also|instead|compare|difference|pros|cons|summary|summarize|why|how about|what about)\b/i.test(
      lower,
    );
  const introducesFreshEntityQuestion =
    /^(?:what|who|which|where|when)\s+(?:is|are|was|were)\s+[A-Z0-9][A-Za-z0-9._-]*/.test(question) &&
    !/\b(it|its|they|them|this|that|he|she|previous|earlier|other|same)\b/i.test(lower);

  if (wordCount <= 7 && hasContinuationCue && !introducesFreshEntityQuestion && (lastUser || targetPool.length > 0)) {
    const contextHint = targetPool[0]?.title ?? lastUser?.content ?? '';
    return {
      retrievalQuery: `${contextHint} ${question}`.trim(),
      preferredDocumentIds: targetPool.slice(0, 2).map((c) => c.documentId),
      isFollowUp: true,
    };
  }

  return {
    retrievalQuery: question,
    preferredDocumentIds: [],
    isFollowUp: false,
  };
}

/**
 * Deduplicates retrieved candidates by documentId and near-identical URL/title before synthesis.
 */
export function deduplicateRetrievedResults(results: SearchResult[]): SearchResult[] {
  const seenIds = new Set<string>();
  const seenUrlTitle = new Set<string>();
  const deduped: SearchResult[] = [];

  for (const r of results) {
    if (seenIds.has(r.document.id)) continue;
    const key = `${r.document.domain}|${r.document.title.trim().toLowerCase()}`;
    if (seenUrlTitle.has(key)) continue;
    seenIds.add(r.document.id);
    seenUrlTitle.add(key);
    deduped.push(r);
  }
  return deduped;
}

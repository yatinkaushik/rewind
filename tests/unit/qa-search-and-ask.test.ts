// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { resolveFollowUpQuery } from '@/ai/conversation-context';
import { synthesizeExtractiveAnswer } from '@/ai/extractive-qa';
import { extractPageContent } from '@/capture/extractor';
import { fuseResultsRrf } from '@/search/rrf';
import { tokenizeText } from '@/search/tokenizer';
import type { ChatMessageRecord, DocumentRecord, SearchResult } from '@/types/domain';

function makeDoc(
  id: string,
  title: string,
  text: string,
  overrides: Partial<DocumentRecord> = {},
): DocumentRecord {
  const now = Date.now();
  return {
    id,
    url: `https://example.org/${id}`,
    domain: 'example.org',
    title,
    description: text.slice(0, 120),
    text,
    category: 'article',
    contentHash: `h_${id}`,
    firstVisitedAt: now - 86_400_000,
    lastVisitedAt: now - 86_400_000,
    visitCount: 1,
    wordCount: text.split(/\s+/).length,
    charCount: text.length,
    originalCharCount: text.length,
    isTruncated: false,
    source: 'captured',
    indexingStatus: 'fully_indexed',
    chunkCount: 1,
    embeddedChunkCount: 1,
    updatedAt: now,
    ...overrides,
  };
}

function makeResult(
  doc: DocumentRecord,
  score: number,
  keywordScore: number,
  semanticScore: number,
  matchedTerms: string[] = [],
): SearchResult {
  return {
    document: doc,
    score,
    keywordScore,
    semanticScore,
    snippet: doc.text.slice(0, 220),
    matchedTerms,
    matchSource: keywordScore > 0 && semanticScore > 0 ? 'hybrid' : semanticScore > 0 ? 'semantic' : 'keyword',
  };
}

describe('Phases 4, 5 & 6 QA Regressions: Multilingual Tokens, Bibliography Stripping & Ask AI', () => {
  it('BUG-03: preserves Hindi Devanagari Unicode terms in tokenizeText while filtering Hindi grammatical particles', () => {
    const tokens = tokenizeText('बेंगलुरु में कम कीमत वाले लैपटॉप और मशीन लर्निंग');
    expect(tokens).toContain('बेंगलुरु');
    expect(tokens).toContain('कम');
    expect(tokens).toContain('कीमत');
    expect(tokens).toContain('लैपटॉप');
    expect(tokens).toContain('मशीन');
    expect(tokens).toContain('लर्निंग');
    expect(tokens).not.toContain('में');
    expect(tokens).not.toContain('वाले');
    expect(tokens).not.toContain('और');
  });

  it('BUG-04: strips trailing Wikipedia references/bibliography blocks without losing article body', () => {
    const body =
      '<p>Bengaluru is the capital city of Karnataka and a major aerospace and software technology hub in southern India, home to IISc, ISRO, HAL, and Electronics City campuses built over multiple decades of engineering investment.</p>' +
      '<p>Multinational semiconductor design centers and venture-backed startups operate across Whitefield, Koramangala, and Outer Ring Road corridors.</p>';
    const doc = new DOMParser().parseFromString(
      `<html><head><title>Bengaluru</title></head><body><main><article><h1>Bengaluru</h1>${body}<div class="mw-references-wrap"><h2>References</h2><ol class="references"><li>Census Municipal Data 1984. ISBN 978-0195682112.</li></ol></div></article></main></body></html>`,
      'text/html',
    );
    const payload = extractPageContent(doc, 'https://encyclopedia.example.org/wiki/Bengaluru');
    expect(payload.text).toContain('Electronics City');
    expect(payload.text).not.toContain('ISBN 978-0195682112');
    expect(payload.text).not.toContain('Census Municipal Data');
  });

  it('BUG-04: rejects single-word accidental body hits on multi-term zero-result queries', () => {
    const grinder = makeDoc(
      'espresso',
      'Burr Espresso Grinder Setup',
      'Adjust the stepped conical burrs following the calibration manual included in the box.',
    );
    const docs = new Map([['espresso', grinder]]);
    const fused = fuseResultsRrf({
      keywordHits: [{ documentId: 'espresso', score: 7.3, matchedTerms: ['manual'] }],
      semanticHits: [],
      documentsById: docs,
      chunkTextById: new Map(),
      queryTerms: ['baroque', 'harpsichord', 'fugue', 'tuning', 'manual', '1722'],
      semanticOnlyMinScore: 0.25,
    });
    expect(fused).toHaveLength(0);
  });

  it('BUG-05: handles topic switches cleanly, suppresses irrelevant sources, answers multi-clause questions, and admits insufficient evidence', () => {
    const pythonDoc = makeDoc(
      'py',
      'Python (programming language) — Encyclopedia',
      'Guido van Rossum created Python in the late 1980s and first released it in 1991. Many sections explain syntax and libraries. After years as BDFL, Guido van Rossum stepped down as Python leader in July 2018 following burnout over PEP 572 walrus operator governance.',
    );
    const snakeDoc = makeDoc(
      'snake',
      'Ball Python Care Guide',
      'Ball pythons are non-venomous reptiles needing warm terrariums and humidity.',
    );
    const blackHoleDoc = makeDoc(
      'bh',
      'Black hole — Astrophysics',
      'In 1915 Albert Einstein developed general relativity, providing field equations behind black holes and the Schwarzschild radius from which light cannot escape.',
    );
    const jacketDoc = makeDoc(
      'jacket',
      'Black Faux Leather Jacket',
      'Heavyweight black faux leather biker jacket with zip pockets.',
    );
    const cricDoc = makeDoc(
      'cric',
      'CricArena — IPL Auction Game',
      'CricArena is a multiplayer IPL auction game where players manage a 100 crore purse and bid across 25 squad slots.',
    );

    // 1. Multi-clause Python question includes BOTH creation AND PEP 572 step-down, and suppresses unrelated snake page
    const q1 = synthesizeExtractiveAnswer({
      question: 'Who created Python and why did he step down as its leader?',
      retrievedResults: [
        makeResult(pythonDoc, 0.04, 18, 0.72, ['created', 'python', 'guido', 'step', 'leader']),
        makeResult(snakeDoc, 0.015, 3, 0.12, ['python']),
      ],
    });
    expect(q1.insufficientEvidence).toBe(false);
    expect(q1.answer).toContain('Guido van Rossum');
    expect(q1.answer).toContain('PEP 572');
    expect(q1.citations.map((c) => c.documentId)).toEqual(['py']);

    // 2. Einstein & black holes suppresses unrelated "Black Jacket"
    const q2 = synthesizeExtractiveAnswer({
      question: 'What is the relationship between Albert Einstein and black holes?',
      retrievedResults: [
        makeResult(blackHoleDoc, 0.04, 16, 0.75, ['albert', 'einstein', 'black', 'holes']),
        makeResult(jacketDoc, 0.012, 2, 0.08, ['black']),
      ],
    });
    expect(q2.insufficientEvidence).toBe(false);
    expect(q2.citations.map((c) => c.documentId)).toEqual(['bh']);

    // 3. Deliberate topic switch ("What is CricArena?") after Python turn must NOT inherit Python context
    const prior: ChatMessageRecord[] = [
      { id: 'u1', conversationId: 'c1', role: 'user', content: 'Who created Python?', mode: 'local_extractive', citations: [], createdAt: 1 },
      { id: 'a1', conversationId: 'c1', role: 'assistant', content: q1.answer, mode: 'local_extractive', citations: q1.citations, createdAt: 2 },
    ];
    const switched = resolveFollowUpQuery('What is CricArena?', prior);
    expect(switched.isFollowUp).toBe(false);
    expect(switched.preferredDocumentIds).toEqual([]);
    expect(switched.retrievalQuery).toBe('What is CricArena?');

    // Genuine anaphoric follow-up MUST resolve to Python
    const follow = resolveFollowUpQuery('Why did he step down?', prior);
    expect(follow.isFollowUp).toBe(true);
    expect(follow.preferredDocumentIds).toEqual(['py']);

    // 4. CricArena present answers cleanly
    const q5 = synthesizeExtractiveAnswer({
      question: 'What is CricArena and how does its IPL auction game work?',
      retrievedResults: [
        makeResult(cricDoc, 0.045, 22, 0.8, ['cricarena', 'ipl', 'auction', 'game']),
        makeResult(jacketDoc, 0.008, 0, 0.1, []),
      ],
    });
    expect(q5.insufficientEvidence).toBe(false);
    expect(q5.citations.map((c) => c.documentId)).toEqual(['cric']);
    expect(q5.answer).toContain('100 crore purse');

    // 5. Missing-evidence query returns insufficientEvidence: true cleanly without fabricating citations
    const unanswerable = synthesizeExtractiveAnswer({
      question: 'What is the internal project Zeus quantum compiler budget?',
      retrievedResults: [
        makeResult(
          makeDoc('studio', 'Budget Studio Rooms', 'Affordable monthly studio rent near metro.'),
          0.009,
          3.1,
          0.05,
          ['budget'],
        ),
      ],
    });
    expect(unanswerable.insufficientEvidence).toBe(true);
    expect(unanswerable.citations).toEqual([]);
  });
});

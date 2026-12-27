const STOPWORDS = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'by',
  'for',
  'from',
  'has',
  'have',
  'he',
  'in',
  'is',
  'it',
  'its',
  'of',
  'on',
  'or',
  'that',
  'the',
  'to',
  'was',
  'were',
  'will',
  'with',
  'this',
  'these',
  'those',
  'you',
  'your',
  'we',
  'they',
  'i',
  'me',
  'my',
  'do',
  'does',
  'did',
  'can',
  'could',
  'would',
  'should',
  'about',
  'also',
  'been',
  'being',
  'become',
  'becomes',
  'called',
  'created',
  'defined',
  'even',
  'had',
  'her',
  'him',
  'his',
  'into',
  'known',
  'made',
  'make',
  'many',
  'more',
  'most',
  'often',
  'only',
  'over',
  'she',
  'some',
  'such',
  'than',
  'their',
  'them',
  'then',
  'there',
  'used',
  'using',
  'very',
  'what',
  'which',
  'who',
  'whom',
  'when',
  'where',
  'why',
  'how',
  // Hindi grammatical particles / helpers (keep domain nouns/adjectives)
  'में',
  'के',
  'की',
  'का',
  'को',
  'से',
  'पर',
  'है',
  'हैं',
  'था',
  'थे',
  'थी',
  'और',
  'या',
  'एक',
  'यह',
  'वह',
  'इस',
  'उस',
  'जो',
  'कि',
  'क्या',
  'क्यों',
  'कैसे',
  'कब',
  'कहाँ',
  'लिए',
  'वाले',
  'वाला',
  'वाली',
  'भी',
  'ही',
  'तो',
  'ने',
]);

/**
 * Tokenizes text for BM25 keyword retrieval while preserving Unicode words (e.g. Hindi Devanagari),
 * identifiers, numbers (prices, stipends, ports, error codes), and hyphenated technical terms.
 */
export function tokenizeText(text: string, options: { removeStopwords?: boolean } = {}): string[] {
  const removeStopwords = options.removeStopwords ?? true;
  const lower = text.normalize('NFKC').toLowerCase();
  const rawTokens = lower.match(/[\p{L}\p{N}\p{M}]+(?:[._-][\p{L}\p{N}\p{M}]+)*/gu) ?? [];
  const tokens: string[] = [];

  for (const tok of rawTokens) {
    if (tok.length > 64) continue;
    // Emit both compound identifier (e.g. "k8s-networking" or "node.js") and sub-parts
    if (tok.includes('-') || tok.includes('_') || tok.includes('.')) {
      if (!removeStopwords || !STOPWORDS.has(tok)) {
        tokens.push(tok);
      }
      const parts = tok.split(/[._-]+/).filter(Boolean);
      for (const part of parts) {
        if (part.length >= 2 && (!removeStopwords || !STOPWORDS.has(part))) {
          tokens.push(part);
        }
      }
    } else {
      if (removeStopwords && STOPWORDS.has(tok)) continue;
      if (tok.length === 1 && !/\d/.test(tok)) continue;
      tokens.push(tok);
    }
  }

  return tokens;
}

export function countTermFrequencies(tokens: string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const token of tokens) {
    counts.set(token, (counts.get(token) ?? 0) + 1);
  }
  return counts;
}

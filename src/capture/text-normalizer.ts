const NAMED_HTML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  hellip: '…',
  bull: '•',
  middot: '·',
  copy: '©',
  reg: '®',
  trade: '™',
  inr: '₹',
  euro: '€',
  pound: '£',
  times: '×',
  rsquo_fallback: "'",
};

const BLOCK_TAG_RE =
  /<\/?(?:p|div|li|br|ul|ol|tr|td|th|h[1-6]|section|article|header|footer|blockquote|pre|hr|table|tbody|thead)(?:\s+[^>]*)?>/gi;
const INLINE_TAG_RE = /<\/?[a-zA-Z][a-zA-Z0-9:-]{0,30}(?:\s+[^<>]{0,300})?\/?>/g;

function decodeHtmlEntitiesOnce(input: string): string {
  return input.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (full, entity: string) => {
    const lower = entity.toLowerCase();
    if (lower.startsWith('#x')) {
      const code = Number.parseInt(lower.slice(2), 16);
      if (Number.isFinite(code) && code >= 32 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff)) {
        return String.fromCodePoint(code);
      }
      return ' ';
    }
    if (lower.startsWith('#')) {
      const code = Number.parseInt(lower.slice(1), 10);
      if (Number.isFinite(code) && code >= 32 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff)) {
        return String.fromCodePoint(code);
      }
      return ' ';
    }
    return NAMED_HTML_ENTITIES[lower] ?? full;
  });
}

/**
 * Safely normalizes escaped/double-encoded HTML markup (common in JobPosting JSON-LD
 * and meta tags) into clean plain text without ever evaluating or executing HTML.
 */
export function normalizeHtmlEntitiesToPlainText(raw: string): string {
  if (!raw) return '';
  let text = raw;
  // Decode up to 2 passes to handle double-escaped entities like &amp;lt;p&amp;gt;
  for (let pass = 0; pass < 2; pass++) {
    const decoded = decodeHtmlEntitiesOnce(text);
    text = decoded;
    if (!/&(?:#x[0-9a-f]+|#\d+|[a-z]+);/i.test(text)) break;
  }

  // Replace tag-like markup with spaces (preserving numeric comparisons like "< 500")
  text = text.replace(BLOCK_TAG_RE, ' ');
  text = text.replace(INLINE_TAG_RE, ' ');

  // Final single entity decode in case an attribute split or edge entity remained
  text = decodeHtmlEntitiesOnce(text);

  return text
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t\r\n]+/g, ' ')
    .trim();
}

export interface TextChunk {
  chunkIndex: number;
  text: string;
  tokenCount: number;
  charStart: number;
  charEnd: number;
  heading?: string;
  pageNumber?: number;
}

export interface ChunkingOptions {
  targetTokens?: number; // Default ~256 model tokens
  overlapTokens?: number; // Default ~32 model tokens
  maxChunksPerDocument?: number; // Guard against enormous pages
}

/**
 * Estimates subword token count conservatively (~1.35 subwords per whitespace word,
 * plus split points for punctuation/identifiers) so chunks fit comfortably within
 * 256-512 transformer token limits without silent truncation.
 */
export function estimateModelTokens(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  const segments = trimmed.split(/[\s/._\-:;,!?()[\]{}"']+/).filter(Boolean);
  return Math.max(1, Math.ceil(segments.length * 1.2));
}

function splitIntoParagraphs(text: string): Array<{ text: string; start: number; end: number; heading?: string }> {
  const results: Array<{ text: string; start: number; end: number; heading?: string }> = [];
  const rawBlocks = text.split(/\n{2,}/);
  let cursor = 0;
  let currentHeading: string | undefined;

  for (const rawBlock of rawBlocks) {
    const idx = text.indexOf(rawBlock, cursor);
    const start = idx >= 0 ? idx : cursor;
    const end = start + rawBlock.length;
    cursor = end;

    const cleaned = rawBlock.replace(/[ \t]+/g, ' ').trim();
    if (!cleaned) continue;

    // Track short heading lines to attach useful context to chunks
    if (cleaned.length <= 100 && !/[.!?]$/.test(cleaned) && cleaned.split('\n').length === 1) {
      currentHeading = cleaned;
    }

    results.push({ text: cleaned, start, end, heading: currentHeading });
  }

  return results;
}

function splitLongBlockBySentences(block: string, maxTokens: number): string[] {
  const sentences = block.match(/[^.!?\n]+[.!?\n]*/g) ?? [block];
  const pieces: string[] = [];
  let current = '';

  for (const sentence of sentences) {
    const trimmed = sentence.trim();
    if (!trimmed) continue;

    const candidate = current ? `${current} ${trimmed}` : trimmed;
    if (estimateModelTokens(candidate) <= maxTokens) {
      current = candidate;
    } else {
      if (current) pieces.push(current);
      if (estimateModelTokens(trimmed) <= maxTokens) {
        current = trimmed;
      } else {
        // Hard word split for exceptionally long unpunctuated blocks
        const words = trimmed.split(/\s+/);
        let wordBuf = '';
        for (const w of words) {
          const next = wordBuf ? `${wordBuf} ${w}` : w;
          if (estimateModelTokens(next) > maxTokens && wordBuf) {
            pieces.push(wordBuf);
            wordBuf = w;
          } else {
            wordBuf = next;
          }
        }
        current = wordBuf;
      }
    }
  }

  if (current) pieces.push(current);
  return pieces;
}

function takeTailOverlap(text: string, overlapTokens: number): string {
  if (overlapTokens <= 0) return '';
  const words = text.trim().split(/\s+/);
  if (words.length <= 4) return '';
  const approxWords = Math.max(1, Math.floor(overlapTokens / 1.25));
  if (words.length <= approxWords) return '';
  return words.slice(-approxWords).join(' ');
}

/**
 * Splits a document into overlapping semantic chunks (~256 tokens, ~32 overlap)
 * while preserving paragraph/sentence boundaries and skipping duplicate chunks.
 */
export function chunkDocumentText(
  title: string,
  text: string,
  options: ChunkingOptions = {},
): TextChunk[] {
  const targetTokens = options.targetTokens ?? 256;
  const overlapTokens = options.overlapTokens ?? 32;
  const maxChunks = options.maxChunksPerDocument ?? 120;

  const cleanText = text.trim();
  if (!cleanText && !title.trim()) return [];
  if (!cleanText) {
    return [
      {
        chunkIndex: 0,
        text: title.trim(),
        tokenCount: estimateModelTokens(title),
        charStart: 0,
        charEnd: title.trim().length,
      },
    ];
  }

  const paragraphs = splitIntoParagraphs(cleanText);
  const units: Array<{ text: string; start: number; end: number; heading?: string }> = [];

  for (const para of paragraphs) {
    if (estimateModelTokens(para.text) <= targetTokens) {
      units.push(para);
    } else {
      const subBlocks = splitLongBlockBySentences(para.text, Math.max(64, targetTokens - 24));
      let offset = para.start;
      for (const sub of subBlocks) {
        const subLen = sub.length;
        units.push({
          text: sub,
          start: offset,
          end: Math.min(para.end, offset + subLen),
          heading: para.heading,
        });
        offset += subLen;
      }
    }
  }

  const chunks: TextChunk[] = [];
  const seenNormalized = new Set<string>();
  let buffer = '';
  let bufferStart = 0;
  let bufferEnd = 0;
  let bufferHeading: string | undefined;

  const flushBuffer = () => {
    const trimmed = buffer.trim();
    if (!trimmed) return;
    // Include title prefix on first chunk for stronger semantic grounding
    const finalContent =
      chunks.length === 0 && title.trim() && !trimmed.toLowerCase().startsWith(title.trim().toLowerCase())
        ? `${title.trim()}\n\n${trimmed}`
        : trimmed;
    const dedupKey = finalContent.toLowerCase().replace(/\s+/g, ' ');
    if (seenNormalized.has(dedupKey)) return;
    seenNormalized.add(dedupKey);

    chunks.push({
      chunkIndex: chunks.length,
      text: finalContent,
      tokenCount: estimateModelTokens(finalContent),
      charStart: bufferStart,
      charEnd: bufferEnd,
      heading: bufferHeading,
    });
  };

  for (const unit of units) {
    if (chunks.length >= maxChunks) break;

    if (!buffer) {
      buffer = unit.text;
      bufferStart = unit.start;
      bufferEnd = unit.end;
      bufferHeading = unit.heading;
      continue;
    }

    const candidate = `${buffer}\n\n${unit.text}`;
    if (estimateModelTokens(candidate) <= targetTokens) {
      buffer = candidate;
      bufferEnd = unit.end;
      if (!bufferHeading && unit.heading) bufferHeading = unit.heading;
    } else {
      const prevBuffer = buffer;
      flushBuffer();
      if (chunks.length >= maxChunks) break;

      const overlap = takeTailOverlap(prevBuffer, overlapTokens);
      if (overlap && estimateModelTokens(`${overlap}\n\n${unit.text}`) <= targetTokens) {
        buffer = `${overlap}\n\n${unit.text}`;
      } else {
        buffer = unit.text;
      }
      bufferStart = unit.start;
      bufferEnd = unit.end;
      bufferHeading = unit.heading;
    }
  }

  if (chunks.length < maxChunks && buffer.trim()) {
    flushBuffer();
  }

  return chunks;
}

/**
 * Chunks extracted PDF pages separately so every chunk retains its exact 1-based pageNumber.
 */
export function chunkPdfPages(
  title: string,
  pages: Array<{ pageNumber: number; text: string }>,
  options: ChunkingOptions = {},
): TextChunk[] {
  const maxChunks = options.maxChunksPerDocument ?? 120;
  const allChunks: TextChunk[] = [];

  for (const page of pages) {
    if (allChunks.length >= maxChunks) break;
    const trimmed = page.text.trim();
    if (!trimmed) continue;

    const remaining = maxChunks - allChunks.length;
    const pageTitle = allChunks.length === 0 ? title : '';
    const pageChunks = chunkDocumentText(pageTitle, trimmed, {
      ...options,
      maxChunksPerDocument: remaining,
    });

    for (const c of pageChunks) {
      allChunks.push({
        ...c,
        chunkIndex: allChunks.length,
        pageNumber: page.pageNumber,
        heading: c.heading ?? `Page ${page.pageNumber}`,
      });
    }
  }

  return allChunks;
}

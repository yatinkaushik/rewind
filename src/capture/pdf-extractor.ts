import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';

export const MAX_PDF_BYTES = 25 * 1024 * 1024; // 25 MB cap
export const MAX_PDF_PAGES = 120;
export const MAX_PDF_TOTAL_CHARS = 180_000;

export interface ExtractedPdfPage {
  pageNumber: number;
  text: string;
}

export interface ExtractedPdfResult {
  title: string;
  pages: ExtractedPdfPage[];
  fullText: string;
  pageCount: number;
  indexedPages: number;
  fileSizeBytes: number;
  isScannedLikely: boolean;
  isTruncated: boolean;
  originalCharCount: number;
}

let workerConfigured = false;

function configurePdfWorker(): void {
  if (workerConfigured) return;
  workerConfigured = true;
  if (typeof chrome !== 'undefined' && chrome.runtime?.getURL) {
    pdfjsLib.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL('pdf/pdf.worker.min.mjs');
  }
}

function sanitizePdfText(raw: string): string {
  return raw
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function hasPdfHeader(bytes: Uint8Array): boolean {
  const probe = new TextDecoder('ascii', { fatal: false }).decode(bytes.subarray(0, 1024));
  return probe.includes('%PDF-');
}

function fallbackTitleFromName(name: string): string {
  const cleaned = name
    .replace(/\.[a-z0-9]+$/i, '')
    .replace(/[_-]+/g, ' ')
    .trim();
  return cleaned || 'PDF Document';
}

/**
 * Extracts title, page-numbered text, and scan-detection metadata locally from PDF bytes.
 * Never executes PDF JavaScript or XFA scripts; enforces strict byte, page, and character caps.
 */
export async function extractPdfFromBytes(
  bytes: Uint8Array,
  options: {
    fileName: string;
    signal?: AbortSignal;
    onProgress?: (page: number, totalPages: number) => void;
  },
): Promise<ExtractedPdfResult> {
  if (options.signal?.aborted) {
    throw new DOMException('PDF extraction cancelled', 'AbortError');
  }
  if (!bytes || bytes.byteLength === 0) {
    throw new Error('Selected PDF file is empty.');
  }
  if (bytes.byteLength > MAX_PDF_BYTES) {
    throw new Error(`PDF exceeds the ${Math.round(MAX_PDF_BYTES / (1024 * 1024))} MB size limit.`);
  }
  if (!hasPdfHeader(bytes)) {
    throw new Error('File does not appear to be a valid PDF document (missing %PDF header).');
  }

  configurePdfWorker();

  const loadingTask = pdfjsLib.getDocument({
    data: bytes,
    enableXfa: false,
    useSystemFonts: false,
    disableFontFace: true,
    stopAtErrors: false,
    verbosity: pdfjsLib.VerbosityLevel.ERRORS,
  });

  if (options.signal) {
    const abortHandler = () => {
      void loadingTask.destroy();
    };
    options.signal.addEventListener('abort', abortHandler, { once: true });
  }

  let pdfDoc: pdfjsLib.PDFDocumentProxy;
  try {
    pdfDoc = await loadingTask.promise;
  } catch (err) {
    if (options.signal?.aborted) {
      throw new DOMException('PDF extraction cancelled', 'AbortError');
    }
    const name = err instanceof Error ? err.name : '';
    const msg = err instanceof Error ? err.message : String(err);
    if (name === 'PasswordException' || /password/i.test(msg)) {
      throw new Error('Password-protected PDFs cannot be indexed.');
    }
    throw new Error(`Unable to parse PDF: ${msg}`);
  }

  try {
    const meta = await pdfDoc.getMetadata().catch(() => null);
    const infoObj =
      meta?.info && typeof meta.info === 'object' ? (meta.info as Record<string, unknown>) : null;
    const rawMetaTitle = typeof infoObj?.Title === 'string' ? sanitizePdfText(infoObj.Title) : '';
    const title = rawMetaTitle.length >= 2 ? rawMetaTitle.slice(0, 200) : fallbackTitleFromName(options.fileName);

    const pageCount = pdfDoc.numPages;
    const pagesToRead = Math.min(pageCount, MAX_PDF_PAGES);
    const pages: ExtractedPdfPage[] = [];

    let totalChars = 0;
    let originalCharCount = 0;
    let isTruncated = pageCount > MAX_PDF_PAGES;

    for (let pageNum = 1; pageNum <= pagesToRead; pageNum++) {
      if (options.signal?.aborted) {
        throw new DOMException('PDF extraction cancelled', 'AbortError');
      }

      const page = await pdfDoc.getPage(pageNum);
      try {
        const textContent = await page.getTextContent();
        let lastY: number | null = null;
        const parts: string[] = [];

        for (const item of textContent.items) {
          if (!('str' in item) || typeof item.str !== 'string') continue;
          const str = item.str;
          const transform = 'transform' in item && Array.isArray(item.transform) ? item.transform : null;
          const y = transform && typeof transform[5] === 'number' ? transform[5] : null;
          if (lastY !== null && y !== null && Math.abs(y - lastY) > 4) {
            parts.push('\n');
          } else if (parts.length > 0 && !parts[parts.length - 1]!.endsWith(' ') && !str.startsWith(' ')) {
            parts.push(' ');
          }
          parts.push(str);
          if (y !== null) lastY = y;
        }

        const cleanedPageText = sanitizePdfText(parts.join(''));
        originalCharCount += cleanedPageText.length;

        if (cleanedPageText.length > 0) {
          const remaining = MAX_PDF_TOTAL_CHARS - totalChars;
          if (remaining <= 0) {
            isTruncated = true;
            break;
          }
          const clipped =
            cleanedPageText.length > remaining ? cleanedPageText.slice(0, remaining) : cleanedPageText;
          if (clipped.length < cleanedPageText.length) isTruncated = true;
          pages.push({ pageNumber: pageNum, text: clipped });
          totalChars += clipped.length;
        }

        options.onProgress?.(pageNum, pagesToRead);
      } finally {
        page.cleanup();
      }
    }

    const fullText = pages.map((p) => `[Page ${p.pageNumber}]\n${p.text}`).join('\n\n');
    const avgCharsPerPage = pagesToRead > 0 ? totalChars / pagesToRead : 0;
    const isScannedLikely = pageCount > 0 && (totalChars < 60 || avgCharsPerPage < 25);

    return {
      title,
      pages,
      fullText,
      pageCount,
      indexedPages: pages.length,
      fileSizeBytes: bytes.byteLength,
      isScannedLikely,
      isTruncated,
      originalCharCount,
    };
  } finally {
    await pdfDoc.cleanup();
    await loadingTask.destroy();
  }
}

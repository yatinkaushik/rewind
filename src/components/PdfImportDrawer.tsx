import React, { useRef, useState } from 'react';
import { FileUp, Loader2, X } from 'lucide-react';
import { extractPdfFromBytes } from '@/capture/pdf-extractor';
import { isSafeHttpUrl } from '@/lib/url-guard';
import { sanitizeAndNormalizeUrl } from '@/privacy/url-sanitizer';
import { useRewindStore } from '@/state/useRewindStore';

interface PdfImportDrawerProps {
  onClose: () => void;
  onIndexed: (title: string) => void;
}

export const PdfImportDrawer: React.FC<PdfImportDrawerProps> = ({ onClose, onIndexed }) => {
  const { indexPdfPayload } = useRewindStore();
  const [pdfUrlInput, setPdfUrlInput] = useState('');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const cancelCurrent = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setIsProcessing(false);
    setStatusMsg('PDF indexing cancelled.');
  };

  const processBytes = async (
    bytes: Uint8Array,
    opts: { fileName: string; normalizedUrl: string; domain: string; sourceType: 'pdf_file' | 'pdf_url' },
    signal: AbortSignal,
  ) => {
    setStatusMsg('Extracting PDF text locally…');
    const extracted = await extractPdfFromBytes(bytes, {
      fileName: opts.fileName,
      signal,
      onProgress: (pg, total) => setStatusMsg(`Extracting page ${pg} of ${total}…`),
    });

    if (extracted.isScannedLikely && extracted.pages.length === 0) {
      throw new Error(
        'This PDF appears to be scanned/image-only with no selectable text (OCR is not bundled).',
      );
    }

    setStatusMsg('Saving pages & queuing semantic index…');
    await indexPdfPayload({
      normalizedUrl: opts.normalizedUrl,
      domain: opts.domain,
      title: extracted.title,
      fileName: opts.fileName,
      sourceType: opts.sourceType,
      pages: extracted.pages,
      pageCount: extracted.pageCount,
      indexedPages: extracted.indexedPages,
      fileSizeBytes: extracted.fileSizeBytes,
      isScannedLikely: extracted.isScannedLikely,
      isTruncated: extracted.isTruncated,
      originalCharCount: extracted.originalCharCount,
    });

    const warn = extracted.isScannedLikely
      ? ' (Low text density — may be partially scanned; OCR not applied.)'
      : '';
    setStatusMsg(`Indexed "${extracted.title}" (${extracted.indexedPages} pages).${warn}`);
    onIndexed(extracted.title);
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMsg(null);
    const controller = new AbortController();
    abortRef.current = controller;
    setIsProcessing(true);
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      await processBytes(
        buf,
        {
          fileName: file.name,
          normalizedUrl: `local-pdf://pending/${encodeURIComponent(file.name)}`,
          domain: 'local-pdf',
          sourceType: 'pdf_file',
        },
        controller.signal,
      );
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setIsProcessing(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const handleUrlSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    const raw = pdfUrlInput.trim();
    if (!isSafeHttpUrl(raw)) {
      setErrorMsg('Enter a valid public http:// or https:// PDF URL.');
      return;
    }
    const urlInfo = sanitizeAndNormalizeUrl(raw);
    if (!urlInfo.isSupported) {
      setErrorMsg('URL is unsupported or points to a restricted page.');
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    setIsProcessing(true);
    setStatusMsg('Downloading public PDF without credentials…');
    try {
      const resp = await fetch(raw, {
        credentials: 'omit',
        signal: controller.signal,
      });
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status} while fetching PDF.`);
      }
      const buf = new Uint8Array(await resp.arrayBuffer());
      const fileName = urlInfo.normalizedUrl.split('/').pop() || 'document.pdf';
      await processBytes(
        buf,
        {
          fileName,
          normalizedUrl: urlInfo.normalizedUrl,
          domain: urlInfo.domain,
          sourceType: 'pdf_url',
        },
        controller.signal,
      );
      setPdfUrlInput('');
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setIsProcessing(false);
    }
  };

  return (
    <div className="mt-2.5 pt-2.5 border-t border-[var(--rw-border)] space-y-2 text-xs">
      <div className="flex items-center justify-between">
        <span className="font-medium text-[var(--rw-text)]">Index PDF Locally (max 25 MB, 120 pages)</span>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close PDF indexer"
          className="p-0.5 text-[var(--rw-text-muted)] hover:text-[var(--rw-text)] cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      <div className="flex items-center gap-2">
        <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-[var(--rw-border)] bg-[var(--rw-bg)] hover:bg-[var(--rw-surface-muted)] cursor-pointer font-medium">
          <FileUp className="w-3.5 h-3.5" />
          Choose local PDF
          <input
            ref={fileRef}
            type="file"
            accept="application/pdf,.pdf"
            disabled={isProcessing}
            onChange={(e) => void handleFileChange(e)}
            className="hidden"
          />
        </label>
        {isProcessing && (
          <button
            type="button"
            onClick={cancelCurrent}
            className="px-2 py-1 rounded border border-[var(--rw-border)] text-[var(--rw-text-muted)] hover:text-[var(--rw-text)] cursor-pointer"
          >
            Cancel
          </button>
        )}
      </div>

      <form onSubmit={(e) => void handleUrlSubmit(e)} className="flex gap-1.5">
        <input
          type="url"
          value={pdfUrlInput}
          onChange={(e) => setPdfUrlInput(e.target.value)}
          disabled={isProcessing}
          placeholder="https://example.com/paper.pdf (public, no cookies)"
          aria-label="Public PDF URL"
          className="flex-1 px-2 py-1 rounded border border-[var(--rw-border)] bg-[var(--rw-bg)] text-[var(--rw-text)] placeholder:text-[var(--rw-text-muted)]"
        />
        <button
          type="submit"
          disabled={isProcessing || !pdfUrlInput.trim()}
          className="px-2.5 py-1 rounded bg-[var(--rw-accent)] text-[var(--rw-accent-fg)] font-medium disabled:opacity-50 cursor-pointer"
        >
          {isProcessing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : 'Fetch'}
        </button>
      </form>

      {statusMsg && <p className="text-[11px] text-[var(--rw-text-muted)]">{statusMsg}</p>}
      {errorMsg && <p className="text-[11px] text-red-600 dark:text-red-400">{errorMsg}</p>}
    </div>
  );
};

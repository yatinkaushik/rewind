import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { chunkPdfPages } from '@/capture/chunker';
import { extractPdfFromBytes } from '@/capture/pdf-extractor';
import { RewindRepository } from '@/db/repository';
import { RewindDatabase } from '@/db/schema';
import { executeHybridSearch } from '@/search/hybrid-search';

/**
 * Generates a valid uncompressed synthetic multi-page PDF binary in memory with real PDF objects and xref table.
 */
function buildSyntheticPdf(pageTexts: string[], title = 'Synthetic Architecture Paper'): Uint8Array {
  const objects: string[] = [];
  const pageCount = pageTexts.length;
  // Obj 1: Catalog, Obj 2: Pages, Obj 3: Font, Obj 4: Info, then per-page: Page (5 + i*2), Content (6 + i*2)
  const pageKids: string[] = [];
  for (let i = 0; i < pageCount; i++) {
    pageKids.push(`${5 + i * 2} 0 R`);
  }
  objects.push(`1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n`);
  objects.push(`2 0 obj\n<< /Type /Pages /Kids [${pageKids.join(' ')}] /Count ${pageCount} >>\nendobj\n`);
  objects.push(`3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n`);
  objects.push(`4 0 obj\n<< /Title (${title}) >>\nendobj\n`);

  for (let i = 0; i < pageCount; i++) {
    const pageObjId = 5 + i * 2;
    const contentObjId = 6 + i * 2;
    const safeText = pageTexts[i]!.replace(/[()\\]/g, ' ');
    const streamBody = `BT\n/F1 12 Tf\n72 720 Td\n(${safeText}) Tj\nET\n`;
    objects.push(
      `${pageObjId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentObjId} 0 R >>\nendobj\n`,
    );
    objects.push(
      `${contentObjId} 0 obj\n<< /Length ${streamBody.length} >>\nstream\n${streamBody}endstream\nendobj\n`,
    );
  }

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(pdf.length);
    pdf += obj;
  }
  const xrefPos = pdf.length;
  pdf += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${offsets.length} /Root 1 0 R /Info 4 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}

describe('PDF Extraction, Page Citations & Deletion', () => {
  it('extracts title, multi-page text with page numbers, chunks, searches, and cascades deletion', async () => {
    const bytes = buildSyntheticPdf([
      'Kubernetes Cilium eBPF packet routing reduces pod networking overhead across worker nodes.',
      'PostgreSQL GIN and BRIN indexes accelerate JSONB containment and append-only timeseries queries.',
    ]);

    const extracted = await extractPdfFromBytes(bytes, { fileName: 'k8s-postgres.pdf' });
    expect(extracted.title).toBe('Synthetic Architecture Paper');
    expect(extracted.pageCount).toBe(2);
    expect(extracted.indexedPages).toBe(2);
    expect(extracted.isScannedLikely).toBe(false);
    expect(extracted.pages[0]!.pageNumber).toBe(1);
    expect(extracted.pages[0]!.text).toContain('Cilium eBPF');
    expect(extracted.pages[1]!.pageNumber).toBe(2);
    expect(extracted.pages[1]!.text).toContain('PostgreSQL GIN');

    const chunks = chunkPdfPages(extracted.title, extracted.pages);
    expect(chunks.some((c) => c.pageNumber === 1)).toBe(true);
    expect(chunks.some((c) => c.pageNumber === 2)).toBe(true);

    const db = new RewindDatabase(`rewind-pdf-test-${crypto.randomUUID()}`);
    await db.open();
    const repo = new RewindRepository(db);
    await repo.init();

    const saved = await repo.upsertPdfDocument({
      normalizedUrl: 'local-pdf://test/k8s-postgres.pdf',
      domain: 'local-pdf',
      title: extracted.title,
      fileName: 'k8s-postgres.pdf',
      sourceType: 'pdf_file',
      pages: extracted.pages,
      pageCount: extracted.pageCount,
      indexedPages: extracted.indexedPages,
      fileSizeBytes: extracted.fileSizeBytes,
      isScannedLikely: extracted.isScannedLikely,
      isTruncated: extracted.isTruncated,
      originalCharCount: extracted.originalCharCount,
    });

    const searchRes = await executeHybridSearch(db, 'PostgreSQL GIN BRIN', { limit: 5 });
    expect(searchRes.results.length).toBe(1);
    expect(searchRes.results[0]!.document.id).toBe(saved.documentId);
    expect(searchRes.results[0]!.pageNumber).toBe(2);

    await repo.deleteDocumentCascade(saved.documentId);
    expect(await db.documents.count()).toBe(0);
    expect(await db.chunks.count()).toBe(0);
    expect(await db.keywordIndex.count()).toBe(0);

    await db.delete();
  });

  it('rejects empty or malformed PDFs and flags scanned/image-only PDFs cleanly', async () => {
    await expect(
      extractPdfFromBytes(new Uint8Array(0), { fileName: 'empty.pdf' }),
    ).rejects.toThrow(/empty/i);

    await expect(
      extractPdfFromBytes(new TextEncoder().encode('<html>not a pdf</html>'), { fileName: 'fake.pdf' }),
    ).rejects.toThrow(/%PDF/i);

    const scannedBytes = buildSyntheticPdf(['   '], 'Scanned Receipt');
    const scanned = await extractPdfFromBytes(scannedBytes, { fileName: 'scanned.pdf' });
    expect(scanned.isScannedLikely).toBe(true);
  });
});

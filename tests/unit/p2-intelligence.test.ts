import { describe, expect, it } from 'vitest';
import {
  generateLocalLlmGroundedAnswer,
  probeLocalGenerativeCapability,
} from '@/ai/local-llm';
import { RewindRepository } from '@/db/repository';
import { RewindDatabase } from '@/db/schema';
import { executeHybridSearch } from '@/search/hybrid-search';
import { parseNaturalLanguageQuery } from '@/search/query-parser';
import { fuseResultsRrf } from '@/search/rrf';

describe('P2 Intelligence: Negative Filters, Near-Duplicate Suppression & Local LLM Capability', () => {
  it('parses negative domain exclusions (-domain / -site:domain) and PDF/web source filters cleanly', async () => {
    const parsedPdf = parseNaturalLanguageQuery('kubernetes networking type:pdf -pinterest.com -site:reddit.com');
    expect(parsedPdf.extractedFilters.sourceType).toBe('pdf');
    expect(parsedPdf.extractedFilters.excludeDomains).toEqual(['pinterest.com', 'reddit.com']);
    expect(parsedPdf.cleanedQuery).toBe('kubernetes networking');

    const parsedWeb = parseNaturalLanguageQuery('docker volumes -pdf');
    expect(parsedWeb.extractedFilters.sourceType).toBe('web');
    expect(parsedWeb.cleanedQuery).toBe('docker volumes');

    const db = new RewindDatabase(`rewind_p2_filters_${Date.now()}`);
    const repo = new RewindRepository(db);
    await repo.init();

    await repo.upsertCapturedPage({
      normalizedUrl: 'https://reddit.com/r/k8s/post1',
      domain: 'reddit.com',
      title: 'Kubernetes networking on Reddit',
      description: 'CNI discussion',
      text: 'Kubernetes CNI discussion on Reddit thread.',
      originalCharCount: 42,
      isTruncated: false,
    });
    await repo.upsertCapturedPage({
      normalizedUrl: 'https://kubernetes.io/docs/cni',
      domain: 'kubernetes.io',
      title: 'Official Kubernetes CNI Documentation',
      description: 'CNI plugins guide',
      text: 'Official Kubernetes CNI plugin networking guide.',
      originalCharCount: 48,
      isTruncated: false,
    });
    await repo.upsertPdfDocument({
      normalizedUrl: 'https://cncf.io/cni-spec.pdf',
      domain: 'cncf.io',
      title: 'CNI Networking Spec PDF',
      fileName: 'cni-spec.pdf',
      sourceType: 'pdf_url',
      pages: [{ pageNumber: 1, text: 'Kubernetes CNI networking specification details.' }],
      pageCount: 1,
      indexedPages: 1,
      fileSizeBytes: 2048,
      isScannedLikely: false,
      isTruncated: false,
      originalCharCount: 48,
    });

    const excludeRes = await executeHybridSearch(db, 'kubernetes networking -reddit.com');
    expect(excludeRes.results.some((r) => r.document.domain === 'reddit.com')).toBe(false);
    expect(excludeRes.results.some((r) => r.document.domain === 'kubernetes.io')).toBe(true);

    const pdfOnlyRes = await executeHybridSearch(db, 'kubernetes networking type:pdf');
    expect(pdfOnlyRes.results).toHaveLength(1);
    expect(pdfOnlyRes.results[0]?.document.source).toBe('pdf_url');

    await db.delete();
  });

  it('suppresses cross-URL near-duplicates (canonicalUrl / contentHash / same domain+title) after ranking', () => {
    const baseDoc = {
      url: 'https://docs.example.org/guide?ref=a',
      canonicalUrl: 'https://docs.example.org/guide',
      domain: 'docs.example.org',
      title: 'Production PostgreSQL Indexing Guide',
      description: 'B-Tree and GIN indexes',
      text: 'Detailed guide covering PostgreSQL B-Tree, GIN, and BRIN indexing strategies for large tables.',
      category: 'documentation' as const,
      contentHash: 'hash_identical_123',
      firstVisitedAt: 1_750_000_000_000,
      lastVisitedAt: 1_750_000_000_000,
      visitCount: 2,
      wordCount: 14,
      charCount: 95,
      originalCharCount: 95,
      isTruncated: false,
      source: 'captured' as const,
      indexingStatus: 'fully_indexed' as const,
      chunkCount: 1,
      embeddedChunkCount: 1,
      updatedAt: 1_750_000_000_000,
    };

    const docsById = new Map([
      ['doc_a', { ...baseDoc, id: 'doc_a' }],
      [
        'doc_b',
        {
          ...baseDoc,
          id: 'doc_b',
          url: 'https://docs.example.org/guide?print=1',
          lastVisitedAt: 1_750_000_050_000,
        },
      ],
      [
        'doc_c',
        {
          ...baseDoc,
          id: 'doc_c',
          url: 'https://postgres.org/vacuum',
          canonicalUrl: undefined,
          domain: 'postgres.org',
          title: 'PostgreSQL Vacuum Internals',
          contentHash: 'hash_distinct_456',
        },
      ],
    ]);

    const fused = fuseResultsRrf({
      keywordHits: [
        { documentId: 'doc_a', score: 5, matchedTerms: ['postgresql'] },
        { documentId: 'doc_b', score: 4.8, matchedTerms: ['postgresql'] },
        { documentId: 'doc_c', score: 3.1, matchedTerms: ['postgresql'] },
      ],
      semanticHits: [],
      documentsById: docsById,
      chunkTextById: new Map(),
      queryTerms: ['postgresql'],
    });

    expect(fused.map((r) => r.document.id)).toEqual(['doc_a', 'doc_c']);
  });

  it('probes Chrome LanguageModel cleanly and falls back safely to extractive synthesis when unavailable', async () => {
    const cap = await probeLocalGenerativeCapability();
    expect(cap.available).toBe(false);
    expect(cap.status).toBe('unavailable');

    const fallbackOut = await generateLocalLlmGroundedAnswer({
      question: 'What was the Postgres guide about?',
      retrievedResults: [
        {
          document: {
            id: 'doc_pg',
            url: 'https://postgres.org/indexes',
            domain: 'postgres.org',
            title: 'Postgres Indexing Guide',
            description: 'B-Tree and GIN guide',
            text: 'PostgreSQL B-Tree indexes speed up equality and range queries across indexed columns.',
            category: 'documentation',
            contentHash: 'h1',
            firstVisitedAt: 1_750_000_000_000,
            lastVisitedAt: 1_750_000_000_000,
            visitCount: 1,
            wordCount: 12,
            charCount: 85,
            originalCharCount: 85,
            isTruncated: false,
            source: 'captured',
            indexingStatus: 'fully_indexed',
            chunkCount: 1,
            embeddedChunkCount: 1,
            updatedAt: 1_750_000_000_000,
          },
          score: 0.9,
          keywordScore: 0.9,
          semanticScore: 0,
          snippet: 'PostgreSQL B-Tree indexes speed up equality and range queries.',
          matchedTerms: ['postgres'],
          matchSource: 'keyword',
        },
      ],
    });

    expect(fallbackOut.usedGenerative).toBe(false);
    expect(fallbackOut.citations).toHaveLength(1);
    expect(fallbackOut.answer).toContain('B-Tree');
  });
});

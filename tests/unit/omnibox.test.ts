import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { RewindRepository } from '@/db/repository';
import { RewindDatabase } from '@/db/schema';
import {
  buildOmniboxSuggestions,
  escapeOmniboxXml,
  resolveOmniboxTargetUrl,
} from '@/search/omnibox';

describe('Omnibox Address Bar Integration', () => {
  it('escapes XML special characters safely in suggestion descriptions', () => {
    const escaped = escapeOmniboxXml(`AT&T <script> "quote" 'single'`);
    expect(escaped).toBe('AT&amp;T &lt;script&gt; &quot;quote&quot; &apos;single&apos;');
  });

  it('builds bounded safe suggestions and resolves fallback URL cleanly', async () => {
    const db = new RewindDatabase(`rewind-omnibox-test-${crypto.randomUUID()}`);
    await db.open();
    const repo = new RewindRepository(db);
    await repo.init();

    await repo.upsertCapturedPage({
      normalizedUrl: 'https://docs.docker.com/storage/overlay2',
      domain: 'docs.docker.com',
      title: 'Docker & Overlay2 <Storage> Guide',
      description: 'Docker volumes and storage drivers',
      text: 'Configure overlay2 storage drivers and persistent Docker volumes cleanly.',
      originalCharCount: 74,
      isTruncated: false,
    });

    // Local PDF pseudo-URLs must never be emitted as omnibox navigation targets
    await repo.upsertPdfDocument({
      normalizedUrl: 'local-pdf://abc/docker-notes.pdf',
      domain: 'local-pdf',
      title: 'Docker Local PDF',
      fileName: 'docker-notes.pdf',
      sourceType: 'pdf_file',
      pages: [{ pageNumber: 1, text: 'Docker overlay2 storage internals' }],
      pageCount: 1,
      indexedPages: 1,
      fileSizeBytes: 1200,
      isScannedLikely: false,
      isTruncated: false,
      originalCharCount: 33,
    });

    const suggestions = await buildOmniboxSuggestions(db, 'docker overlay2', 6);
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0]!.content).toBe('https://docs.docker.com/storage/overlay2');
    expect(suggestions[0]!.description).toContain('Docker &amp; Overlay2 &lt;Storage&gt; Guide');

    const direct = await resolveOmniboxTargetUrl(
      db,
      'https://docs.docker.com/storage/overlay2',
      'chrome-extension://ext/sidepanel.html',
    );
    expect(direct).toBe('https://docs.docker.com/storage/overlay2');

    const fallback = await resolveOmniboxTargetUrl(
      db,
      'nonexistent quantum topic',
      'chrome-extension://ext/sidepanel.html',
    );
    expect(fallback).toBe('chrome-extension://ext/sidepanel.html?q=nonexistent%20quantum%20topic');

    await db.delete();
  });
});

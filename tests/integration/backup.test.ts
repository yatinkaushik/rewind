import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { DEFAULT_EMBEDDING_MODEL } from '@/ai/constants';
import {
  createPortableBackup,
  parseAndPreviewBackup,
  restorePortableBackup,
} from '@/db/backup';
import { RewindRepository } from '@/db/repository';
import { RewindDatabase } from '@/db/schema';
import { normalizeVector } from '@/search/vector';

describe('Portable Backup & Restore Security and Round-Trip', () => {
  it('omits Gemini API keys, validates untrusted imports, merges safely, and queues missing embeddings', async () => {
    const srcDb = new RewindDatabase(`rewind-src-bak-${crypto.randomUUID()}`);
    await srcDb.open();
    const srcRepo = new RewindRepository(srcDb);
    await srcRepo.init();
    await srcRepo.updateSettings({ geminiApiKey: 'AIzaSecretShouldNeverExport' });

    const doc = await srcRepo.upsertCapturedPage({
      normalizedUrl: 'https://docs.python.org/3/library/asyncio.html',
      domain: 'docs.python.org',
      title: 'Python Asyncio Documentation',
      description: 'Coroutines and tasks in Python asyncio',
      text: 'Use asyncio.gather and TaskGroup to schedule concurrent coroutines in Python.',
      originalCharCount: 79,
      isTruncated: false,
    });
    const col = await srcRepo.createCollection('Python Notes');
    await srcRepo.addDocumentToCollection(col.id, doc.documentId);

    const vec = normalizeVector([1, 0.5, ...new Array(382).fill(0)]);
    await srcRepo.saveChunkEmbeddings(doc.documentId, DEFAULT_EMBEDDING_MODEL, [
      { chunkId: `${doc.documentId}#0`, vector: vec },
    ]);

    // 1. Export without embeddings (smaller portable format)
    const exportedJson = JSON.stringify(
      await createPortableBackup(srcDb, { includeEmbeddings: false, includeConversations: true }),
    );
    expect(exportedJson).not.toContain('AIzaSecretShouldNeverExport');

    const preview = parseAndPreviewBackup(exportedJson);
    expect(preview.valid).toBe(true);
    expect(preview.counts.documents).toBe(1);
    expect(preview.counts.collections).toBe(1);
    expect(preview.warnings.length).toBeGreaterThan(0);

    // 2. Restore into a fresh DB and ensure existing records aren't overwritten + reembed job queued
    const dstDb = new RewindDatabase(`rewind-dst-bak-${crypto.randomUUID()}`);
    await dstDb.open();
    const dstRepo = new RewindRepository(dstDb);
    await dstRepo.init();

    const restored = await restorePortableBackup(dstDb, preview.payload!, {
      mode: 'merge',
      includeConversations: true,
    });
    expect(restored.restoredDocuments).toBe(1);
    expect(restored.restoredCollections).toBe(1);
    expect(restored.queuedReindexJobs).toBe(1);
    expect(await dstDb.indexingJobs.where('status').equals('queued').count()).toBe(1);

    // Second merge pass must skip existing captured doc rather than overwriting
    const secondPass = await restorePortableBackup(dstDb, preview.payload!, {
      mode: 'merge',
      includeConversations: true,
    });
    expect(secondPass.skippedExisting).toBe(1);

    await srcDb.delete();
    await dstDb.delete();
  });

  it('rejects prototype-polluting backups and strips javascript: URLs from untrusted imports', () => {
    const protoPolluted =
      '{"format":"rewind-backup","backupVersion":1,"documents":[{"__proto__":{"pwn":true},"url":"https://a.com","title":"x"}]}';
    const protoRes = parseAndPreviewBackup(protoPolluted);
    expect(protoRes.valid).toBe(false);
    expect(protoRes.errors[0]).toMatch(/prototype/i);

    const xssBackup = JSON.stringify({
      format: 'rewind-backup',
      backupVersion: 1,
      documents: [
        { id: 'bad', url: 'javascript:alert(1)', title: 'Evil' },
        { id: 'good', url: 'https://example.org/safe', title: 'Safe Page', text: 'Valid content' },
      ],
      visits: [],
    });
    const xssPreview = parseAndPreviewBackup(xssBackup);
    expect(xssPreview.valid).toBe(true);
    expect(xssPreview.counts.documents).toBe(1);
    expect(xssPreview.warnings[0]).toMatch(/unsafe URLs/i);
  });
});

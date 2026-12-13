import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { describe, expect, it } from 'vitest';
import { computeTextDiff } from '@/capture/version-diff';
import { createPortableBackup, parseAndPreviewBackup, restorePortableBackup } from '@/db/backup';
import { RewindRepository } from '@/db/repository';
import { RewindDatabase } from '@/db/schema';

describe('Page Version Tracking, Retention & Backup Compatibility', () => {
  it('captures changed snapshots on revisit, skips duplicates, computes diffs, enforces maxVersions, and cascades deletion', async () => {
    const db = new RewindDatabase(`rewind-ver-test-${crypto.randomUUID()}`);
    await db.open();
    const repo = new RewindRepository(db);
    await repo.init();
    await repo.updateSettings({ maxVersionsPerDoc: 2 });

    const base = Date.now() - 10_000;
    const url = 'https://docs.example.com/pricing';

    // Visit 1
    const v1 = await repo.upsertCapturedPage({
      normalizedUrl: url,
      domain: 'docs.example.com',
      title: 'Cloud Plans',
      description: 'Pricing tiers',
      text: 'Starter tier costs 10 USD monthly. Pro tier includes 100 GB storage.',
      originalCharCount: 70,
      isTruncated: false,
      visitedAt: base,
    });

    // Visit 2: identical text -> NO duplicate snapshot
    await repo.upsertCapturedPage({
      normalizedUrl: url,
      domain: 'docs.example.com',
      title: 'Cloud Plans',
      description: 'Pricing tiers',
      text: 'Starter tier costs 10 USD monthly. Pro tier includes 100 GB storage.',
      originalCharCount: 70,
      isTruncated: false,
      visitedAt: base + 1000,
    });
    expect(await db.documentVersions.where('documentId').equals(v1.documentId).count()).toBe(0);

    // Visit 3: changed price
    await repo.upsertCapturedPage({
      normalizedUrl: url,
      domain: 'docs.example.com',
      title: 'Cloud Plans',
      description: 'Pricing tiers',
      text: 'Starter tier costs 15 USD monthly. Pro tier includes 200 GB storage.',
      originalCharCount: 70,
      isTruncated: false,
      visitedAt: base + 2000,
    });

    // Visit 4 & Visit 5 -> tests maxVersionsPerDoc = 2 cap
    await repo.upsertCapturedPage({
      normalizedUrl: url,
      domain: 'docs.example.com',
      title: 'Cloud Plans',
      description: 'Pricing tiers',
      text: 'Starter tier costs 15 USD monthly. Pro tier includes 500 GB storage.',
      originalCharCount: 70,
      isTruncated: false,
      visitedAt: base + 3000,
    });
    await repo.upsertCapturedPage({
      normalizedUrl: url,
      domain: 'docs.example.com',
      title: 'Cloud Plans',
      description: 'Pricing tiers',
      text: 'Starter tier costs 15 USD monthly. Enterprise SSO added cleanly.',
      originalCharCount: 68,
      isTruncated: false,
      visitedAt: base + 4000,
    });

    const history = await repo.getDocumentVersions(v1.documentId);
    expect(history.versions).toHaveLength(2);
    // Newest stored snapshot is Visit 4 compared against Visit 5
    const latestDiff = history.versions[0]!.diffFromPreviousOrCurrent;
    expect(latestDiff.added.some((l) => l.includes('Enterprise SSO'))).toBe(true);
    expect(latestDiff.removed.some((l) => l.includes('500 GB storage'))).toBe(true);

    const diffCheck = computeTextDiff('Old line alpha.\nShared line.', 'Shared line.\nNew line beta.');
    expect(diffCheck.added).toEqual(['New line beta.']);
    expect(diffCheck.removed).toEqual(['Old line alpha.']);
    expect(diffCheck.unchangedCount).toBe(1);

    // Backup round-trip includes documentVersions safely
    const backup = await createPortableBackup(db, { includeEmbeddings: false, includeConversations: false });
    expect(backup.documentVersions).toHaveLength(2);
    const preview = parseAndPreviewBackup(JSON.stringify(backup));
    expect(preview.valid).toBe(true);

    const dstDb = new RewindDatabase(`rewind-ver-dst-${crypto.randomUUID()}`);
    await dstDb.open();
    const dstRepo = new RewindRepository(dstDb);
    await dstRepo.init();
    await restorePortableBackup(dstDb, preview.payload!);
    expect(await dstDb.documentVersions.count()).toBe(2);

    // Cascading delete removes all stored snapshots
    await repo.deleteDocumentCascade(v1.documentId);
    expect(await db.documentVersions.count()).toBe(0);

    await db.delete();
    await dstDb.delete();
  });

  it('migrates cleanly from legacy Dexie v4 to v5 without losing existing data', async () => {
    const dbName = `rewind-v4-mig-${crypto.randomUUID()}`;
    const legacy = new Dexie(dbName);
    legacy.version(4).stores({
      documents: 'id, url, domain, category, lastVisitedAt, firstVisitedAt, updatedAt, contentHash, indexingStatus, source',
      visits: '++id, documentId, domain, visitedAt, [documentId+visitedAt]',
      chunks: 'id, documentId, chunkIndex, [documentId+chunkIndex]',
      embeddings: 'chunkId, documentId, model, createdAt',
      keywordIndex: '[term+documentId], term, documentId',
      indexingJobs: 'id, documentId, status, nextRunAt, [status+nextRunAt], updatedAt',
      categories: 'id, documentCount',
      collections: 'id, kind, updatedAt, documentCount',
      collectionItems: '[collectionId+documentId], collectionId, documentId, addedAt',
      graphEdges: 'id, sourceDocId, targetDocId, weight, updatedAt',
      blockedDomains: 'domain, reason, addedAt',
      conversations: 'id, updatedAt',
      messages: 'id, conversationId, createdAt, [conversationId+createdAt]',
      settings: 'id',
      schemaMeta: 'key',
    });
    await legacy.open();
    await legacy.table('documents').put({
      id: 'legacy_doc',
      url: 'https://example.org/v4',
      domain: 'example.org',
      title: 'Legacy v4 Document',
      description: 'desc',
      text: 'Legacy body text.',
      category: 'general',
      contentHash: 'h1',
      firstVisitedAt: 1000,
      lastVisitedAt: 1000,
      visitCount: 1,
      wordCount: 3,
      charCount: 17,
      originalCharCount: 17,
      isTruncated: false,
      source: 'captured',
      indexingStatus: 'keyword_indexed',
      chunkCount: 1,
      embeddedChunkCount: 0,
      updatedAt: 1000,
    });
    legacy.close();

    const upgraded = new RewindDatabase(dbName);
    await upgraded.open();
    const repo = new RewindRepository(upgraded);
    await repo.init();
    const doc = await upgraded.documents.get('legacy_doc');
    expect(doc?.title).toBe('Legacy v4 Document');
    const settings = await repo.getSettings();
    expect(settings.maxVersionsPerDoc).toBe(5);

    await upgraded.delete();
  });
});

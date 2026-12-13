import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { DEFAULT_EMBEDDING_MODEL, MULTILINGUAL_EMBEDDING_MODEL } from '@/ai/constants';
import { RewindRepository } from '@/db/repository';
import { RewindDatabase } from '@/db/schema';
import { assignDocumentToAutoCollection, generateCollectionLabel } from '@/search/clustering';
import { executeHybridSearch } from '@/search/hybrid-search';
import { normalizeVector } from '@/search/vector';

describe('Smart Collections & Auto Topic Clustering', () => {
  it('creates, renames, merges, filters search by collection, and preserves memories when deleting collection', async () => {
    const db = new RewindDatabase(`rewind-col-test-${crypto.randomUUID()}`);
    await db.open();
    const repo = new RewindRepository(db);
    await repo.init();

    const d1 = await repo.upsertCapturedPage({
      normalizedUrl: 'https://kubernetes.io/docs/concepts/cluster-administration/networking/',
      domain: 'kubernetes.io',
      title: 'Kubernetes Cluster Networking',
      description: 'Pod networking and CNI plugins',
      text: 'Kubernetes assigns every Pod its own IP address across CNI plugins like Calico and Cilium.',
      originalCharCount: 95,
      isTruncated: false,
    });

    const d2 = await repo.upsertCapturedPage({
      normalizedUrl: 'https://postgresql.org/docs/current/indexes.html',
      domain: 'postgresql.org',
      title: 'PostgreSQL Indexes Overview',
      description: 'B-Tree and GIN indexing',
      text: 'B-Tree and GIN indexes speed up equality and JSONB lookups in PostgreSQL.',
      originalCharCount: 75,
      isTruncated: false,
    });

    const c1 = await repo.createCollection('Infra Notes');
    const c2 = await repo.createCollection('Database Study');
    await repo.addDocumentToCollection(c1.id, d1.documentId);
    await repo.addDocumentToCollection(c2.id, d2.documentId);

    // Search scoped inside Collection c1 must return only d1 even on broad query
    const scoped = await executeHybridSearch(db, 'indexes plugins', {
      explicitFilters: { collectionId: c1.id },
      limit: 10,
    });
    expect(scoped.results.every((r) => r.document.id !== d2.documentId)).toBe(true);

    // Merge c2 into c1
    await repo.mergeCollections(c2.id, c1.id);
    const mergedDocs = await repo.getCollectionDocuments(c1.id);
    expect(mergedDocs).toHaveLength(2);

    // Deleting collection with deleteMemories=false must NOT delete documents
    await repo.deleteCollection(c1.id, false);
    expect(await db.collections.count()).toBe(0);
    expect(await db.documents.count()).toBe(2);

    // Re-add and verify deleteDocumentCascade cleans up collectionItems
    const c3 = await repo.createCollection('To Clean');
    await repo.addDocumentToCollection(c3.id, d1.documentId);
    await repo.deleteDocumentCascade(d1.documentId);
    expect(await db.collectionItems.where('collectionId').equals(c3.id).count()).toBe(0);
    expect((await db.collections.get(c3.id))?.documentCount).toBe(0);

    await db.delete();
  });

  it('auto-clusters similar same-model documents incrementally without mixing models', async () => {
    const db = new RewindDatabase(`rewind-autocluster-${crypto.randomUUID()}`);
    await db.open();
    const repo = new RewindRepository(db);
    await repo.init();

    const p1 = await repo.upsertCapturedPage({
      normalizedUrl: 'https://react.dev/reference/react/useMemo',
      domain: 'react.dev',
      title: 'React useMemo Reference',
      description: 'Memoize expensive calculations in React components',
      text: 'useMemo caches expensive calculation results between React component re-renders.',
      originalCharCount: 80,
      isTruncated: false,
    });
    const p2 = await repo.upsertCapturedPage({
      normalizedUrl: 'https://react.dev/reference/react/useCallback',
      domain: 'react.dev',
      title: 'React useCallback Reference',
      description: 'Cache function definitions across React renders',
      text: 'useCallback caches function definitions across React component re-renders.',
      originalCharCount: 74,
      isTruncated: false,
    });
    const p3 = await repo.upsertCapturedPage({
      normalizedUrl: 'https://travel.example.com/kyoto',
      domain: 'travel.example.com',
      title: 'Kyoto 5-Day Train Itinerary',
      description: 'Shinkansen and Fushimi Inari guide',
      text: 'Visit Kiyomizu-dera, Arashiyama bamboo grove, and Fushimi Inari shrine in Kyoto.',
      originalCharCount: 82,
      isTruncated: false,
    });

    const vecReact1 = normalizeVector([1, 0.2, 0, ...new Array(381).fill(0)]);
    const vecReact2 = normalizeVector([0.98, 0.22, 0.05, ...new Array(381).fill(0)]);
    const vecTravel = normalizeVector([0, 0, 1, ...new Array(381).fill(0)]);

    await repo.saveChunkEmbeddings(p1.documentId, DEFAULT_EMBEDDING_MODEL, [
      { chunkId: `${p1.documentId}#0`, vector: vecReact1 },
    ]);
    await repo.saveChunkEmbeddings(p2.documentId, DEFAULT_EMBEDDING_MODEL, [
      { chunkId: `${p2.documentId}#0`, vector: vecReact2 },
    ]);
    // Different model vector must never merge into p1/p2 cluster even if direction overlapped
    await repo.saveChunkEmbeddings(p3.documentId, MULTILINGUAL_EMBEDDING_MODEL, [
      { chunkId: `${p3.documentId}#0`, vector: vecTravel },
    ]);

    await assignDocumentToAutoCollection(db, p1.documentId);
    const colId = await assignDocumentToAutoCollection(db, p2.documentId);
    await assignDocumentToAutoCollection(db, p3.documentId);

    expect(colId).toBeTruthy();
    const cols = await repo.listCollections();
    expect(cols).toHaveLength(1);
    expect(cols[0]!.kind).toBe('auto');
    expect(cols[0]!.documentCount).toBe(2);

    const label = generateCollectionLabel([
      { title: 'React useMemo Reference', domain: 'react.dev', category: 'documentation' },
      { title: 'React useCallback Reference', domain: 'react.dev', category: 'documentation' },
    ]);
    expect(label.name).toContain('React');

    await db.delete();
  });
});

import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { DEFAULT_EMBEDDING_MODEL, MULTILINGUAL_EMBEDDING_MODEL } from '@/ai/constants';
import { RewindRepository } from '@/db/repository';
import { RewindDatabase } from '@/db/schema';
import {
  extractTechnicalEntities,
  getRelatedMemories,
  updateKnowledgeGraphForDocument,
} from '@/search/knowledge-graph';
import { normalizeVector } from '@/search/vector';

describe('Lightweight Local Knowledge Graph & Related Memories', () => {
  it('connects related memories via shared entities, compatible vectors, collections, and sessions while purging edges on delete', async () => {
    const db = new RewindDatabase(`rewind-kg-test-${crypto.randomUUID()}`);
    await db.open();
    const repo = new RewindRepository(db);
    await repo.init();

    const t0 = Date.now();
    const k1 = await repo.upsertCapturedPage({
      normalizedUrl: 'https://kubernetes.io/docs/concepts/services-networking/',
      domain: 'kubernetes.io',
      title: 'Kubernetes Services and Cilium eBPF Routing',
      description: 'Cilium CNI pod networking',
      text: 'Kubernetes uses Calico and Cilium eBPF datapaths to interconnect worker Pod subnets.',
      originalCharCount: 88,
      isTruncated: false,
      visitedAt: t0,
    });

    const k2 = await repo.upsertCapturedPage({
      normalizedUrl: 'https://cilium.io/blog/ebpf-kube-proxy/',
      domain: 'cilium.io',
      title: 'Replacing kube-proxy with Cilium eBPF in Kubernetes',
      description: 'Cilium eBPF guide',
      text: 'Learn how Cilium eBPF accelerates Kubernetes Service load balancing.',
      originalCharCount: 70,
      isTruncated: false,
      visitedAt: t0 + 8 * 60_000, // Same session window (< 40 min)
    });

    const k3 = await repo.upsertCapturedPage({
      normalizedUrl: 'https://cooking.example.com/pasta',
      domain: 'cooking.example.com',
      title: 'Homemade Tomato Basil Pasta',
      description: 'Pasta recipe',
      text: 'Simmer ripe tomatoes, garlic, olive oil, and fresh basil.',
      originalCharCount: 56,
      isTruncated: false,
      visitedAt: t0 - 5 * 86_400_000,
    });

    const vK1 = normalizeVector([1, 0.25, ...new Array(382).fill(0)]);
    const vK2 = normalizeVector([0.96, 0.28, ...new Array(382).fill(0)]);
    const vPastaDiffModel = normalizeVector([1, 0.25, ...new Array(382).fill(0)]);

    await repo.saveChunkEmbeddings(k1.documentId, DEFAULT_EMBEDDING_MODEL, [
      { chunkId: `${k1.documentId}#0`, vector: vK1 },
    ]);
    await repo.saveChunkEmbeddings(k2.documentId, DEFAULT_EMBEDDING_MODEL, [
      { chunkId: `${k2.documentId}#0`, vector: vK2 },
    ]);
    // Incompatible model must NEVER trigger a false vector similarity edge
    await repo.saveChunkEmbeddings(k3.documentId, MULTILINGUAL_EMBEDDING_MODEL, [
      { chunkId: `${k3.documentId}#0`, vector: vPastaDiffModel },
    ]);

    const entities = extractTechnicalEntities(
      'Kubernetes Services and Cilium eBPF Routing',
      'Cilium eBPF kube-proxy',
    );
    expect(entities.some((e) => /kubernetes|cilium/i.test(e))).toBe(true);

    const edges = await updateKnowledgeGraphForDocument(db, k1.documentId);
    expect(edges.some((e) => e.targetDocId === k2.documentId)).toBe(true);
    expect(edges.some((e) => e.targetDocId === k3.documentId)).toBe(false);

    const related = await getRelatedMemories(db, k1.documentId, 5);
    expect(related).toHaveLength(1);
    expect(related[0]!.document.id).toBe(k2.documentId);
    expect(related[0]!.reasons.some((r) => /Similar content|Shared:|Same browsing session/.test(r))).toBe(
      true,
    );

    // Deleting k2 must clean up graphEdges pointing to k2 cleanly
    await repo.deleteDocumentCascade(k2.documentId);
    expect(await db.graphEdges.where('targetDocId').equals(k2.documentId).count()).toBe(0);
    expect(await getRelatedMemories(db, k1.documentId, 5)).toHaveLength(0);

    await db.delete();
  });
});

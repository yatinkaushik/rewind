import { beforeEach, describe, expect, it } from 'vitest';
import { DurableIndexingQueue } from '@/db/queue';
import { RewindRepository } from '@/db/repository';
import { RewindDatabase } from '@/db/schema';
import { executeHybridSearch } from '@/search/hybrid-search';
import { tokenizeText } from '@/search/tokenizer';
import { normalizeVector, VectorIndexCache } from '@/search/vector';
import { validateRuntimeRequest } from '@/types/messages';

function deterministicVec(text: string): Float32Array {
  const vec = new Float32Array(384);
  for (const tok of tokenizeText(text, { removeStopwords: false })) {
    let h = 2166136261;
    for (let i = 0; i < tok.length; i++) {
      h ^= tok.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    vec[Math.abs(h) % 384] = (vec[Math.abs(h) % 384] ?? 0) + 1;
  }
  return normalizeVector(vec);
}

describe('RW-001, RW-003 & RW-002 Regression Suite', () => {
  let db: RewindDatabase;
  let repo: RewindRepository;

  beforeEach(async () => {
    db = new RewindDatabase(`rewind-rw-reg-${crypto.randomUUID()}`);
    repo = new RewindRepository(db);
    await repo.init();
  });

  it('RW-001: recovers failed >64-chunk jobs, backfills missing embeddings, and sanitizes diagnostics', async () => {
    // 1. Capture a large 75+ chunk article (reproducing the Wikipedia >64-chunk failure pattern)
    const sections = Array.from({ length: 280 }, (_, i) => {
      return `Section ${i + 1}: Historical trade networks connected maritime ports across the Indian Ocean and Mediterranean basin, exchanging spices, textiles, astronomy manuscripts, and shipbuilding techniques over centuries of monsoon navigation.\n\nSubsection ${i + 1}b: Archaeological pottery records and epigraphic inscriptions document multi-generational merchant guilds, port customs, and navigational almanacs preserved across ancient coastal libraries and repositories.`;
    }).join('\n\n');

    const largeRes = await repo.upsertCapturedPage({
      normalizedUrl: 'https://en.example.org/wiki/Maritime_Trade',
      domain: 'en.example.org',
      title: 'Maritime Trade History',
      description: 'Long multi-section encyclopedic reference page.',
      text: sections,
      originalCharCount: sections.length,
      isTruncated: false,
      visitedAt: 1_000_000,
    });
    expect(largeRes.chunkCount).toBeGreaterThan(64);
    expect(largeRes.enqueuedJobId).toBeDefined();

    // 2. Capture a second page whose job was deleted/lost (missing embeddings with no job)
    const orphanedRes = await repo.upsertCapturedPage({
      normalizedUrl: 'https://docs.example.org/distributed-consensus',
      domain: 'docs.example.org',
      title: 'Distributed Consensus Algorithms',
      description: 'Raft and Paxos overview.',
      text: 'Consensus protocols allow distributed nodes to agree on replicated log entries even when minority nodes fail.',
      originalCharCount: 110,
      isTruncated: false,
      visitedAt: 1_000_100,
    });
    await db.indexingJobs.where('documentId').equals(orphanedRes.documentId).delete();

    // 3. Add a metadata-only history import (0 chunks, intentionally skipped)
    await repo.importHistoryMetadata([
      {
        normalizedUrl: 'https://history.example.org/bookmark',
        domain: 'history.example.org',
        title: 'Old Bookmark Entry',
        visitedAt: 900_000,
      },
    ]);

    // Simulate failed >64-chunk IPC payload error containing a raw private URL
    await db.indexingJobs.update(largeRes.enqueuedJobId!, {
      status: 'failed',
      attempts: 4,
      lastError:
        'Invalid offscreen inference payload for https://en.example.org/wiki/Maritime_Trade?token=secret123',
      updatedAt: 1_000_200,
    });

    const beforeDiag = await repo.getIndexingDiagnostics(false);
    expect(beforeDiag.totalChunks).toBe(largeRes.chunkCount + orphanedRes.chunkCount);
    expect(beforeDiag.embeddedChunks).toBe(0);
    expect(beforeDiag.failedJobs).toBe(1);
    expect(beforeDiag.failedChunks).toBe(largeRes.chunkCount);
    expect(beforeDiag.pendingChunks).toBe(orphanedRes.chunkCount);
    expect(beforeDiag.skippedReasons.history_metadata_only_docs).toBe(1);
    expect(beforeDiag.sanitizedLastError).not.toContain('secret123');
    expect(beforeDiag.sanitizedLastError).toContain('[redacted-url]');

    // Run repair + batched offscreen IPC simulation respecting validateRuntimeRequest's <=64 cap
    const repairQueue = await repo.enqueueMissingEmbeddings({ retryFailed: true });
    expect(repairQueue.requeuedFailed).toBe(1);
    expect(repairQueue.backfilledDocs).toBe(1);

    const queue = new DurableIndexingQueue(db, repo, async (_docId, chunks) => {
      const vectors: Float32Array[] = [];
      for (let i = 0; i < chunks.length; i += 16) {
        const batch = chunks.slice(i, i + 16).map((c) => c.text);
        const validated = validateRuntimeRequest({
          type: 'OFFSCREEN_EMBED_TEXTS',
          texts: batch,
          modelId: 'Xenova/all-MiniLM-L6-v2',
          role: 'passage',
        });
        expect(validated).not.toBeNull();
        for (const text of batch) {
          vectors.push(deterministicVec(text));
        }
      }
      return { model: 'Xenova/all-MiniLM-L6-v2', vectors };
    });

    const drained = await queue.processAvailableJobs(20);
    expect(drained.succeeded).toBe(2);
    expect(drained.failed).toBe(0);

    const afterDiag = await repo.getIndexingDiagnostics(false);
    expect(afterDiag.embeddedChunks).toBe(afterDiag.eligibleChunks);
    expect(afterDiag.failedChunks).toBe(0);
    expect(afterDiag.pendingChunks).toBe(0);
    expect(afterDiag.progressPct).toBe(100);

    const docAfter = await db.documents.get(largeRes.documentId);
    expect(docAfter?.indexingStatus).toBe('fully_indexed');
    expect(docAfter?.embeddedChunkCount).toBe(largeRes.chunkCount);
  });

  it('RW-001 + Vault: reports locked status safely without leaking and resumes backfill after unlock', async () => {
    await repo.upsertCapturedPage({
      normalizedUrl: 'https://notes.example.org/encryption-guide',
      domain: 'notes.example.org',
      title: 'Web Crypto Storage Notes',
      description: 'AES-GCM key wrapping guide.',
      text: 'AES-GCM 256 provides authenticated encryption with associated data across local browser storage.',
      originalCharCount: 100,
      isTruncated: false,
      visitedAt: 2_000_000,
    });

    await repo.vault.enableVaultWithMigration('CorrectHorseBattery99!', {
      includeRecoveryKey: false,
    });
    repo.vault.lock('manual');

    const lockedDiag = await repo.getIndexingDiagnostics(false);
    expect(lockedDiag.vaultLocked).toBe(true);
    expect(lockedDiag.totalDocuments).toBe(1);
    expect(lockedDiag.sanitizedLastError).toContain('Vault is locked');

    await repo.vault.unlock('CorrectHorseBattery99!');
    const queue = new DurableIndexingQueue(db, repo, async (_docId, chunks) => ({
      model: 'Xenova/all-MiniLM-L6-v2',
      vectors: chunks.map((c) => deterministicVec(c.text)),
    }));
    const res = await queue.processAvailableJobs(10);
    expect(res.succeeded).toBe(1);

    const unlockedDiag = await repo.getIndexingDiagnostics(false);
    expect(unlockedDiag.vaultLocked).toBe(false);
    expect(unlockedDiag.progressPct).toBe(100);
  });

  it('RW-003: domain-level cascade deletion removes target host + subdomains while preserving other memories', async () => {
    const aiRoot = await repo.upsertCapturedPage({
      normalizedUrl: 'https://chatgpt.com/c/old-session-1',
      domain: 'chatgpt.com',
      title: 'Private ChatGPT Prompt Session',
      description: 'Legacy capture before exclusion update',
      text: 'Confidential project budget breakdown and personal medical notes.',
      originalCharCount: 64,
      isTruncated: false,
      visitedAt: 1_000,
    });
    const aiSub = await repo.upsertCapturedPage({
      normalizedUrl: 'https://team.chatgpt.com/c/old-session-2',
      domain: 'team.chatgpt.com',
      title: 'Team AI Session',
      description: 'Legacy capture',
      text: 'Internal architectural review notes shared in chat.',
      originalCharCount: 51,
      isTruncated: false,
      visitedAt: 2_000,
    });
    const keepDoc = await repo.upsertCapturedPage({
      normalizedUrl: 'https://kubernetes.io/docs/concepts/services/',
      domain: 'kubernetes.io',
      title: 'Kubernetes Services Documentation',
      description: 'ClusterIP and LoadBalancer routing',
      text: 'Services expose an application running on a set of Pods as a network service.',
      originalCharCount: 79,
      isTruncated: false,
      visitedAt: 3_000,
    });

    const queue = new DurableIndexingQueue(db, repo, async (_docId, chunks) => ({
      model: 'Xenova/all-MiniLM-L6-v2',
      vectors: chunks.map((c) => deterministicVec(c.text)),
    }));
    await queue.processAvailableJobs(10);

    await repo.saveConversationTurn(
      'conv-chatgpt-cleanup',
      'Summarize my budget chat',
      {
        id: 'msg-u1',
        conversationId: 'conv-chatgpt-cleanup',
        role: 'user',
        content: 'Summarize my budget chat',
        mode: 'local_extractive',
        citations: [],
        createdAt: 4_000,
      },
      {
        id: 'msg-a1',
        conversationId: 'conv-chatgpt-cleanup',
        role: 'assistant',
        content: 'Based on your session: Private ChatGPT Prompt Session discussed budget breakdown.',
        mode: 'local_extractive',
        citations: [
          {
            documentId: aiRoot.documentId,
            url: 'https://chatgpt.com/c/old-session-1',
            domain: 'chatgpt.com',
            title: 'Private ChatGPT Prompt Session',
            snippet: 'Confidential project budget breakdown',
            visitedAt: 1_000,
          },
        ],
        createdAt: 4_001,
      },
    );

    const countBefore = await repo.countDomainDocuments('https://www.chatgpt.com');
    expect(countBefore).toEqual({ domain: 'chatgpt.com', documentCount: 2 });

    const del = await repo.deleteDomainCascade('chatgpt.com');
    expect(del).toEqual({ domain: 'chatgpt.com', deletedDocuments: 2 });

    expect(await db.documents.get(aiRoot.documentId)).toBeUndefined();
    expect(await db.documents.get(aiSub.documentId)).toBeUndefined();
    expect(await db.chunks.where('documentId').equals(aiRoot.documentId).count()).toBe(0);
    expect(await db.embeddings.where('documentId').equals(aiRoot.documentId).count()).toBe(0);
    expect(await db.visits.where('documentId').equals(aiRoot.documentId).count()).toBe(0);
    expect(await db.keywordIndex.where('documentId').equals(aiRoot.documentId).count()).toBe(0);
    expect(await db.documents.get(keepDoc.documentId)).toBeDefined();

    const messages = await db.messages.toArray();
    const assistantMsg = messages.find((m) => m.role === 'assistant');
    expect(assistantMsg?.content).toContain('[Response redacted');
    expect(assistantMsg?.citations).toHaveLength(0);
  });

  it('RW-002: keeps true primary-topic matches ahead of recent multi-visit single-term distractors', async () => {
    const dayMs = 86_400_000;
    const now = 100 * dayMs;

    // Distractor visited 12 times very recently sharing only 1 generic term ("distributed" / "systems")
    const distractor = await repo.upsertCapturedPage({
      normalizedUrl: 'https://blog.example.org/systems-events-calendar',
      domain: 'blog.example.org',
      title: 'Weekly Distributed Systems Meetup Schedule',
      description: 'Social events and meetup schedule.',
      text: 'Upcoming weekend coffee meetups, networking dinners, and systems workshop announcements.',
      originalCharCount: 88,
      isTruncated: false,
      visitedAt: now - 1000,
    });
    for (let v = 0; v < 10; v++) {
      await repo.upsertCapturedPage({
        normalizedUrl: 'https://blog.example.org/systems-events-calendar',
        domain: 'blog.example.org',
        title: 'Weekly Distributed Systems Meetup Schedule',
        description: 'Social events and meetup schedule.',
        text: 'Upcoming weekend coffee meetups, networking dinners, and systems workshop announcements.',
        originalCharCount: 88,
        isTruncated: false,
        visitedAt: now - 500 + v,
      });
    }

    // Older genuine target matching core query semantics + body evidence
    const target = await repo.upsertCapturedPage({
      normalizedUrl: 'https://encyclopedia.example.org/topic/raft-protocol',
      domain: 'encyclopedia.example.org',
      title: 'Raft (consensus algorithm)',
      description: 'Fault-tolerant distributed systems consensus protocol.',
      text: 'Raft is a distributed consensus algorithm designed by Diego Ongaro and John Ousterhout to be more understandable than Paxos.',
      originalCharCount: 127,
      isTruncated: false,
      visitedAt: now - 15 * dayMs,
    });

    expect(distractor.documentId).not.toBe(target.documentId);

    const queue = new DurableIndexingQueue(db, repo, async (_docId, chunks) => ({
      model: 'Xenova/all-MiniLM-L6-v2',
      vectors: chunks.map((c) => deterministicVec(c.text)),
    }));
    await queue.processAvailableJobs(10);

    const vectorCache = new VectorIndexCache();
    const res = await executeHybridSearch(db, 'Distributed consensus protocol created by Diego Ongaro', {
      vectorCache,
      now,
      embedQuery: async (q) => deterministicVec(q),
    });

    expect(res.results[0]?.document.id).toBe(target.documentId);
  });
});
